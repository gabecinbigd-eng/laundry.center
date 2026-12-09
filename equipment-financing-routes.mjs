import { locationAllowed, permittedLocations, scopedSql, workspaceWide } from './location-access.mjs';
import { query, transaction } from './db.mjs';
import { findLocation } from './locations.mjs';
import { fleetAssets } from './fleet.mjs';
import { canConfigureFinance } from './permissions.mjs';
import { estimateValuation } from './valuation.mjs';
import { equipmentFinancingPdf } from './equipment-financing-pdf.mjs';
import { fromJson, getLoan, linkLoanQuote, loanError, loanId, loanStages, readLoanFee, readScenario, recordLoanStage } from './equipment-financing.mjs';
import { financingError, loanCalculator, loanDetail, loanList } from './equipment-financing-views.mjs';

const root = '/workspace/equipment-financing';
const operator = '/catalog/equipment-financing';
const privateLoan = root+'/:loan';
const back = (res,id)=>res.redirect(303,root+'/'+id);
const fail = (res,message,status=422)=>res.status(status).page('Check equipment financing',financingError(message));

export function registerEquipmentFinancing(app,{origin,privatePage,protectedWrite}) {
  const owner = (req,res,next)=>canConfigureFinance(req.user)?next():res.sendStatus(403);
  const admin = (req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
  const sameOrigin = (req,res,next)=>req.headers.origin===origin?next():res.sendStatus(403);
  const write = [protectedWrite,owner,sameOrigin];
  const wrapped = callback=>async(req,res)=>{
    try { return await callback(req,res); } catch(error) {
      if (error.code==='LOAN_INPUT') return fail(res,error.message);
      if (error.code==='ER_DUP_ENTRY') return fail(res,'This supplier quote is already linked to another loan.',409);
      throw error;
    }
  };

  app.get(root,privatePage,owner,async(req,res)=>{
    const scope=scopedSql(req.user,'loan.location_id');
    const [rows,locations,lenders] = await Promise.all([
      query(`SELECT loan.*,l.name AS location,p.name AS lender FROM equipment_loans loan JOIN locations l ON l.id=loan.location_id
        JOIN financing_partners p ON p.id=loan.lender_id WHERE loan.org_id=?${scope.sql} ORDER BY loan.id DESC LIMIT 200`,[req.user.org_id,...scope.values]),
      query('SELECT id,name,finance_currency FROM locations WHERE org_id=? ORDER BY name',[req.user.org_id]),
      query("SELECT id,name FROM financing_partners WHERE relationship<>'inactive' ORDER BY name"),
    ]);
    res.page('Equipment financing',loanList(req.user,{rows,locations:permittedLocations(req.user,locations),lenders,selected:loanId(req.query.location)}));
  });

  app.get(operator,privatePage,admin,async(req,res)=>{
    const stage=loanStages.includes(req.query.stage)?req.query.stage:'';
    const rows = await query(`SELECT loan.*,l.name AS location,p.name AS lender,o.name AS organization FROM equipment_loans loan
      JOIN locations l ON l.id=loan.location_id JOIN financing_partners p ON p.id=loan.lender_id JOIN organizations o ON o.id=loan.org_id
      WHERE (?='' OR loan.stage=?) ORDER BY loan.id DESC LIMIT 200`,[stage,stage]);
    res.page('Equipment financing operator',loanList(req.user,{rows,stage,operator:true}));
  });

  app.post(root,...write,wrapped(async(req,res)=>{
    const locationId=loanId(req.body.location),lender=loanId(req.body.lender);
    const title=typeof req.body.title==='string'?req.body.title.trim():'';
    const scenario=readScenario(req.body);
    if (!scenario || !title || title.length>160 || !locationId || !locationAllowed(req.user,locationId) || !lender) {
      return fail(res,'Choose a location and lender, name the purchase, and enter valid equipment assumptions.');
    }
    const id=await transaction(async db=>{
      const [location]=await query('SELECT id,finance_currency FROM locations WHERE id=? AND org_id=? FOR UPDATE',[locationId,req.user.org_id],db);
      const [partner]=await query("SELECT id FROM financing_partners WHERE id=? AND relationship<>'inactive'",[lender],db);
      if (!location || !partner) return null;
      const result=await query(`INSERT INTO equipment_loans(org_id,location_id,lender_id,created_by,title,currency,scenario,created_at)
        VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
      [req.user.org_id,locationId,lender,req.user.id,title,location.finance_currency,JSON.stringify(scenario)],db);
      await query(`INSERT INTO equipment_loan_events(loan_id,actor_id,stage,note,occurred_at)
        VALUES (?,?,'draft','',UTC_TIMESTAMP())`,[result.insertId,req.user.id],db);
      return result.insertId;
    });
    if (!id) return fail(res,'Choose a location in your workspace and an active lender.');
    return back(res,id);
  }));

  const calculatorLocations = user=>query('SELECT id,name,finance_currency FROM locations WHERE org_id=? ORDER BY name',[user.org_id])
    .then(rows=>permittedLocations(user,rows));
  app.get(root+'/calculator',privatePage,owner,async(req,res)=>{
    const locations=await calculatorLocations(req.user);
    const selected=locations.find(loc=>loc.id===loanId(req.query.location));
    res.page('Equipment financing calculator',loanCalculator(req.user,locations,selected));
  });
  app.post(root+'/calculator',...write,async(req,res)=>{
    const locations=await calculatorLocations(req.user);
    const location=locations.find(loc=>loc.id===loanId(req.body.location));
    const scenario=readScenario(req.body);
    if (!location || !scenario) return fail(res,'Choose a location and enter valid equipment assumptions.');
    return res.page('Equipment financing calculator',loanCalculator(req.user,locations,location,scenario));
  });

  app.get(privateLoan,privatePage,owner,async(req,res)=>{
    const id=loanId(req.params.loan);
    const loan=id && await getLoan(id,req.user);
    if (!loan) return res.sendStatus(404);
    const [[location],[lender],events,fees,quotes,partners] = await Promise.all([
      query('SELECT name FROM locations WHERE id=? AND org_id=?',[loan.location_id,loan.org_id]),
      query('SELECT * FROM financing_partners WHERE id=?',[loan.lender_id]),
      query('SELECT * FROM equipment_loan_events WHERE loan_id=? ORDER BY id DESC',[id]),
      query("SELECT * FROM equipment_loan_fees WHERE loan_id=? AND (?=1 OR payer='borrower') ORDER BY id DESC",[id,req.user.is_admin?1:0]),
      query(`SELECT q.id,q.status,p.name FROM supplier_quote_requests q JOIN parts p ON p.id=q.part_id
        WHERE q.org_id=? AND ((?=1 AND q.status<>'closed') OR q.id=?) ORDER BY q.id DESC`,[loan.org_id,workspaceWide(req.user)?1:0,loan.supplier_quote_id]),
      loan.stage==='draft'?query("SELECT id,name FROM financing_partners WHERE relationship<>'inactive' OR id=? ORDER BY name",[loan.lender_id]):[],
    ]);
    res.page('Equipment financing application',loanDetail(req.user,loan,{location,lender,events,fees,quotes,partners}));
  });

  app.post(privateLoan+'/scenario',...write,wrapped(async(req,res)=>{
    const id=loanId(req.params.loan), selected=loanId(req.body.lender), scenario=readScenario(req.body);
    if (!id || !selected || !scenario) return fail(res,'Choose a lender and enter valid equipment assumptions.');
    const updated=await transaction(async db=>{
      const loan=await getLoan(id,req.user,db,true);
      if (!loan) return null;
      if (loan.stage!=='draft') throw loanError('Only draft assumptions can be edited.');
      const [partner]=await query("SELECT id FROM financing_partners WHERE id=? AND (relationship<>'inactive' OR id=?)",[selected,loan.lender_id],db);
      if (!partner) throw loanError('Choose an active lender.');
      await query('UPDATE equipment_loans SET lender_id=?,scenario=? WHERE id=?',[selected,JSON.stringify(scenario),id],db);
      return true;
    });
    return updated?back(res,id):res.sendStatus(404);
  }));

  app.post(privateLoan+'/stage',...write,wrapped(async(req,res)=>{
    const id=loanId(req.params.loan);
    if (!id || !await recordLoanStage(req.user,id,req.body)) return res.sendStatus(404);
    return back(res,id);
  }));

  app.post(privateLoan+'/quote',...write,wrapped(async(req,res)=>{
    const id=loanId(req.params.loan);
    if (!id || !await linkLoanQuote(req.user,id,req.body.quote)) return res.sendStatus(404);
    return back(res,id);
  }));

  app.post(privateLoan+'/fees',...write,admin,wrapped(async(req,res)=>{
    const id=loanId(req.params.loan), fee=readLoanFee(req.body);
    if (!id) return res.sendStatus(404);
    if (!fee) return fail(res,'Enter a positive fee, payer and status. A paid fee needs a reconciliation reference.');
    const saved=await transaction(async db=>{
      if (!await getLoan(id,req.user,db,true)) return false;
      const feeId=loanId(req.body.fee);
      if (req.body.fee && !feeId) return false;
      if (feeId) {
        const result=await query(`UPDATE equipment_loan_fees SET status=?,reference=? WHERE id=? AND loan_id=?
          AND status IN ('proposed','agreed')`,[fee.status,fee.reference,feeId,id],db);
        if (!result.affectedRows) throw loanError('Only open fee records can be reconciled.');
      } else {
        await query(`INSERT INTO equipment_loan_fees(loan_id,recorded_by,kind,payer,amount_minor,status,reference,recorded_at)
          VALUES (?,?,?,?,?,?,?,UTC_TIMESTAMP())`,[id,req.user.id,fee.kind,fee.payer,fee.amount,fee.status,fee.reference],db);
      }
      return true;
    });
    return saved?back(res,id):res.sendStatus(404);
  }));

  app.get(privateLoan+'/packet.pdf',privatePage,owner,async(req,res)=>{
    const id=loanId(req.params.loan);
    const loan=id && await getLoan(id,req.user);
    if (!loan) return res.sendStatus(404);
    const [location,[lender],[organization],fleet,[row]]=await Promise.all([
      findLocation(loan.org_id,loan.location_id),query('SELECT name FROM financing_partners WHERE id=?',[loan.lender_id]),
      query('SELECT name FROM organizations WHERE id=?',[loan.org_id]),
      fleetAssets(loan.org_id,{location:loan.location_id}),
      query('SELECT scenario FROM location_valuations WHERE location_id=?',[loan.location_id]),
    ]);
    if (!location || !lender) return res.sendStatus(404);
    const doc=equipmentFinancingPdf({loan,lender,location:{...location,organization:organization?.name},fleet,
      valuation:row?estimateValuation(fromJson(row.scenario)):null});
    res.attachment('LaundroCat-equipment-financing-'+id+'.pdf');
    doc.pipe(res);
    doc.end();
  });
}
