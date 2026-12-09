import { locationAllowed } from './location-access.mjs';
import express from 'express';
import { safeEqual } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { findLocation } from './locations.mjs';
import { canAccessFinance, canConfigureFinance } from './permissions.mjs';
import { importBytes, machineKey, paymentConnectors, sourceKey } from './payment-connectors.mjs';
import { financePeriod, importPaymentRows, lockFinanceLocation, machinePerformance, readExpense, readFinanceSettings,
  replacementCandidates, saveMachineMapping, weekdayPerformance } from './location-finance.mjs';
import { financeError, financeView } from './location-finance-views.mjs';

const route = '/workspace/locations/:location/financials';
const intId = value => typeof value==='string' && /^[1-9]\d{0,9}$/.test(value) && Number(value)<=2147483647 ? Number(value) : null;
const pathFor = loc => '/workspace/locations/'+loc.id+'/financials';
const redirect = (res,location,anchor='',params)=>res.redirect(303,pathFor(location)+(params?'?'+new URLSearchParams(params):'')+anchor);
const failure = (res,loc,message,status=422)=>res.status(status).page('Check location financials',financeError(loc,message));

export function registerLocationFinance(app,{origin,privatePage,protectedWrite}) {
  app.use(route,privatePage,async(req,res,next)=>{
    if (!canAccessFinance(req.user)) return res.sendStatus(403);
    const locationId = intId(req.params.location);
    const loc = locationId && locationAllowed(req.user,locationId) && await findLocation(req.user.org_id,locationId);
    if (!loc) return res.sendStatus(404);
    req.financeLocation = loc;
    next();
  });
  const sameOrigin = (req,res,next)=>req.headers.origin===origin?next():res.sendStatus(403);
  const configure = (req,res,next)=>canConfigureFinance(req.user)?next():res.sendStatus(403);

  app.get(route,async(req,res)=>{
    const loc = req.financeLocation;
    const period = financePeriod(req.query.start,req.query.end);
    if (!period) return failure(res,loc,'Choose a date range of 1 to 366 days.');
    const data = await transaction(async db=>{
      const read = (statement,values)=>query(statement,values,db);
      const [settings] = await read('SELECT finance_currency,floor_area_sqft FROM locations WHERE id=? AND org_id=?',
        [loc.id,loc.org_id]);
      const range = [loc.id,period.start,period.end];
      const receiptId = intId(req.query.import);
      const [totals,week,assets,expenseTotals,expenses,mappings,imports,receipts] = await Promise.all([
        read(`SELECT asset_id,COALESCE(SUM(amount_minor),0) AS net,
          SUM(GREATEST(amount_minor,0)) AS gross,SUM(GREATEST(-amount_minor,0)) AS refunds,SUM(turns) AS turns
          FROM payment_transactions WHERE location_id=? AND activity_date BETWEEN ? AND ? GROUP BY asset_id`,range),
        read(`SELECT WEEKDAY(activity_date) AS weekday,COUNT(DISTINCT activity_date) AS days,SUM(amount_minor) AS net
          FROM payment_transactions WHERE location_id=? AND activity_date BETWEEN ? AND ? GROUP BY WEEKDAY(activity_date)`,range),
        read(`SELECT a.id,a.name,a.serial_number,a.model_id,(a.location_id <=> ?) AS current_location,
          m.slug,m.model_number,m.attributes,se.category_id
          FROM assets a LEFT JOIN models m ON m.id=a.model_id LEFT JOIN series se ON se.id=m.series_id
          WHERE a.org_id=? AND (a.location_id=? OR EXISTS(SELECT 1 FROM payment_transactions t
            WHERE t.asset_id=a.id AND t.location_id=? AND t.activity_date BETWEEN ? AND ?)) ORDER BY a.name,a.id`,
          [loc.id,loc.org_id,loc.id,...range]),
        read(`SELECT category,SUM(amount_minor) AS total FROM location_expenses WHERE location_id=?
          AND expense_date BETWEEN ? AND ? AND voided_at IS NULL GROUP BY category ORDER BY category`,range),
        read(`SELECT id,expense_date,category,description,amount_minor FROM location_expenses WHERE location_id=?
          AND expense_date BETWEEN ? AND ? AND voided_at IS NULL ORDER BY expense_date DESC,id DESC LIMIT 100`,range),
        read(`SELECT map.source_key,map.machine_key,a.name,(a.location_id <=> map.location_id) AS current_location FROM payment_machine_mappings map
          JOIN assets a ON a.id=map.asset_id WHERE map.location_id=? ORDER BY map.source_key,map.machine_key`,[loc.id]),
        read('SELECT * FROM payment_imports WHERE location_id=? ORDER BY id DESC LIMIT 15',[loc.id]),
        receiptId ? read('SELECT * FROM payment_imports WHERE location_id=? AND id=?',[loc.id,receiptId]) : [],
      ]);
      const machines = machinePerformance(assets,totals,period.days);
      const flagged = machines.filter(asset=>asset.underperforming);
      const categories = [...new Set(flagged.map(asset=>asset.category_id).filter(Boolean))];
      const catalog = categories.length ? await read(`SELECT m.id,m.slug,m.model_number,m.attributes,b.name AS brand,se.category_id
        FROM models m JOIN series se ON se.id=m.series_id JOIN brands b ON b.id=se.brand_id
        WHERE m.published=1 AND se.category_id IN (${categories.map(()=>'?').join(',')})`,categories) : [];
      for (const machine of flagged) machine.candidates = replacementCandidates(machine,catalog);
      const revenue = totals.reduce((sum,row)=>({
        gross:sum.gross+Number(row.gross),refunds:sum.refunds+Number(row.refunds),net:sum.net+Number(row.net),
        machineNet:sum.machineNet+(row.asset_id===null?0:Number(row.net)),turns:sum.turns+Number(row.turns),
      }),{gross:0,refunds:0,net:0,machineNet:0,turns:0});
      return {settings,period,revenue,machines,week:weekdayPerformance(week),expenseTotals,expenses,mappings,imports,
        receipt:receipts[0],connectors:[...paymentConnectors.values()],hasRevenue:totals.length>0};
    });
    res.page('Location financials',financeView(req.user,{...loc,...data.settings},data));
  });

  app.post(route+'/import',sameOrigin,express.raw({type:'multipart/form-data',limit:importBytes+64*1024}),async(req,res)=>{
    const loc = req.financeLocation;
    const type = req.get('content-type');
    if (!Buffer.isBuffer(req.body) || !/^multipart\/form-data;/i.test(type || '')) return res.sendStatus(415);
    let form;
    try { form = await new Response(req.body,{headers:{'Content-Type':type}}).formData(); } catch { return res.sendStatus(400); }
    if (!safeEqual(form.get('csrf'),req.user.csrf)) return res.sendStatus(403);
    const options = Object.fromEntries(form);
    const source = sourceKey(options.source);
    const connector = paymentConnectors.get(options.connector);
    const file = options.file;
    if (!source || !connector || !(file instanceof File)) return failure(res,loc,'Choose an export file, a connector and a consistent source key.');
    if (!file.size || file.size>importBytes) return failure(res,loc,'Select a CSV file of 2 MB or less.');
    try {
      const rows = await connector.normalize(Buffer.from(await file.arrayBuffer()),options,loc.finance_currency);
      const result = await importPaymentRows(loc,req.user,source,connector.id,rows);
      const dates = rows.map(row=>row.date).sort();
      const end = dates.at(-1);
      const start = financePeriod(dates[0],end) ? dates[0] : end.slice(0,8)+'01';
      return redirect(res,loc,'#imports',{import:result.id,start,end});
    } catch (error) {
      if (error.code!=='PAYMENT_INPUT') throw error;
      return failure(res,loc,error.message);
    }
  });

  app.post(route+'/machine-mapping',sameOrigin,protectedWrite,async(req,res)=>{
    const loc = req.financeLocation;
    const source = sourceKey(req.body.source), key = machineKey(req.body.machine), asset = intId(req.body.asset);
    if (!source || !key || !asset) return failure(res,loc,'Enter the source key and machine ID, and select a registered machine.');
    try { await saveMachineMapping(loc,source,key,asset); } catch(error) {
      if (error.code!=='PAYMENT_INPUT') throw error;
      return failure(res,loc,error.message);
    }
    return redirect(res,loc,'#imports');
  });

  app.post(route+'/expenses',sameOrigin,protectedWrite,async(req,res)=>{
    const loc = req.financeLocation;
    const expense = readExpense(req.body);
    if (!expense) return failure(res,loc,'Enter a valid date, category, description and positive expense amount.');
    const saved = await transaction(async db=>{
      const locked = await lockFinanceLocation(loc,db);
      if (!locked || locked.finance_currency!==req.body.currency) return false;
      await query(`INSERT INTO location_expenses(location_id,recorded_by,expense_date,category,description,amount_minor)
        VALUES (?,?,?,?,?,?)`,[loc.id,req.user.id,expense.date,expense.category,expense.description,expense.amount],db);
      return true;
    });
    if (!saved) return failure(res,loc,'The location currency changed. Reload before recording an expense.',409);
    const period = financePeriod(req.body.start,req.body.end);
    return redirect(res,loc,'#expenses',period && expense.date>=period.start && expense.date<=period.end ?
      {start:period.start,end:period.end} : {start:expense.date.slice(0,8)+'01',end:expense.date});
  });

  app.post(route+'/expenses/:expense/void',sameOrigin,protectedWrite,async(req,res)=>{
    const loc = req.financeLocation;
    const expense = intId(req.params.expense);
    if (!expense) return res.sendStatus(404);
    const result = await query(`UPDATE location_expenses SET voided_at=UTC_TIMESTAMP(),voided_by=?
      WHERE id=? AND location_id=? AND voided_at IS NULL`,[req.user.id,expense,loc.id]);
    if (!result.affectedRows) return res.sendStatus(404);
    const period = financePeriod(req.body.start,req.body.end);
    res.redirect(303,pathFor(loc)+(period?'?'+new URLSearchParams({start:period.start,end:period.end}):'')+'#expenses');
  });

  app.post(route+'/settings',sameOrigin,protectedWrite,configure,async(req,res)=>{
    const loc = req.financeLocation;
    const settings = readFinanceSettings(req.body);
    if (!settings) return failure(res,loc,'Enter a supported two-decimal currency code and positive square footage, if known.');
    const saved = await transaction(async db=>{
      const locked = await lockFinanceLocation(loc,db);
      if (!locked) return false;
      if (locked.finance_currency!==settings.currency) {
        const [counts] = await query(`SELECT EXISTS(SELECT 1 FROM payment_transactions WHERE location_id=?) OR
          EXISTS(SELECT 1 FROM location_expenses WHERE location_id=?) AS has_entries`,[loc.id,loc.id],db);
        if (counts.has_entries) return false;
      }
      await query('UPDATE locations SET finance_currency=?,floor_area_sqft=? WHERE id=?',
        [settings.currency,settings.area,loc.id],db);
      return true;
    });
    if (!saved) return failure(res,loc,'The currency cannot change after recording payments or expenses.',409);
    return redirect(res,loc);
  });
}
