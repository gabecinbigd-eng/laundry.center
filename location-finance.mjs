import { dateOnly, todayDate } from './fleet.mjs';
import { query, transaction } from './db.mjs';
import { currencyCode, machineKey, minorUnits, paymentError, sourceKey } from './payment-connectors.mjs';

export const expenseCategories = [
  ['rent','Rent and occupancy'],['utilities','Utilities'],['payroll','Payroll'],['repairs','Repairs and maintenance'],
  ['supplies','Supplies'],['fees','Payment processing fees'],['insurance','Insurance'],['marketing','Marketing'],
  ['taxes','Operating taxes and licenses'],['other','Other operating expenses'],
];
export const weekdays = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
const dayMilliseconds = 86400000;
export const underperformThreshold = 0.7;
const DateUtc = date => Date.parse(date+'T00:00:00Z');

export function financePeriod(start,end,today=todayDate()) {
  if (!start && !end) return {start:today.slice(0,8)+'01',end:today,days:Number(today.slice(-2))};
  if (!dateOnly(start) || !dateOnly(end)) return null;
  const days = (DateUtc(end)-DateUtc(start))/dayMilliseconds+1;
  return days>0 && days<=366 ? {start,end,days} : null;
}

export const expenseLabel = category => expenseCategories.find(([key])=>key===category)?.[1] || 'Other';
export function readExpense(body) {
  const description = typeof body.description==='string' ? body.description.trim() : '';
  const date = dateOnly(body.date);
  const amount = minorUnits(body.amount);
  if (!date || !description || description.length>200 || !amount || amount<0 ||
    !expenseCategories.some(([key])=>key===body.category)) return null;
  return {date,description,category:body.category,amount};
}

const allowedCurrencies = new Set(Intl.supportedValuesOf('currency').filter(currency=>
  new Intl.NumberFormat('en',{style:'currency',currency}).resolvedOptions().maximumFractionDigits===2));
export function readFinanceSettings(body) {
  const currency = currencyCode(body.currency);
  const area = typeof body.floor_area==='string' ? body.floor_area.trim() : '';
  if (!allowedCurrencies.has(currency) || (area && (!/^\d{1,8}(\.\d{1,2})?$/.test(area) || !Number(area)))) return null;
  return {currency,area:area||null};
}

export async function lockFinanceLocation(location,db) {
  const [row] = await query('SELECT id,finance_currency FROM locations WHERE id=? AND org_id=? FOR UPDATE',
    [location.id,location.org_id],db);
  return row;
}

export async function saveMachineMapping(location,source,machine,assetId) {
  if (!sourceKey(source) || !machineKey(machine)) throw paymentError('Enter the export source and machine identifier.');
  await transaction(async db=>{
    if (!await lockFinanceLocation(location,db)) throw paymentError('Location unavailable.');
    const [asset] = await query('SELECT id FROM assets WHERE id=? AND location_id=? AND org_id=? FOR UPDATE',
      [assetId,location.id,location.org_id],db);
    if (!asset) throw paymentError('Choose a machine registered at this location.');
    await query(`INSERT INTO payment_machine_mappings(location_id,source_key,machine_key,asset_id) VALUES (?,?,?,?)
      ON DUPLICATE KEY UPDATE asset_id=VALUES(asset_id)`,[location.id,source,machine,assetId],db);
  });
}

const chunkSize = 250;
const placeholders = count => Array(count).fill('?').join(',');
const batches = function* (rows) {
  for (let offset=0; offset<rows.length; offset+=chunkSize) yield rows.slice(offset,offset+chunkSize);
};

function sameTransaction(a,b) {
  return a.date===b.date && a.amount===b.amount && a.turns===b.turns && a.assetId===b.assetId;
}

export async function importPaymentRows(location,user,source,connector,rows,runTransaction=transaction) {
  return runTransaction(async db=>{
    const state = await lockFinanceLocation(location,db);
    if (!state || state.finance_currency!==location.finance_currency) {
      throw paymentError('The location currency changed. Reload the page and import again.');
    }
    const [assets,mappings] = await Promise.all([
      query('SELECT id,serial_number FROM assets WHERE location_id=? AND org_id=? ORDER BY id FOR UPDATE',[location.id,location.org_id],db),
      query('SELECT machine_key,asset_id FROM payment_machine_mappings WHERE location_id=? AND source_key=?',[location.id,source],db),
    ]);
    const bySerial = Map.groupBy(assets,row=>row.serial_number);
    const validAssets = new Set(assets.map(row=>row.id));
    const aliases = new Map(mappings.map(row=>[row.machine_key,row.asset_id]));
    const byId = new Map();
    for (const batch of batches([...new Set(rows.map(row=>row.externalId))])) {
      const stored = await query(`SELECT external_id,asset_id,source_machine_key,activity_date,amount_minor,turns FROM payment_transactions
        WHERE location_id=? AND source_key=? AND external_id IN (${placeholders(batch.length)})`,[location.id,source,...batch],db);
      for (const row of stored) byId.set(row.external_id,{
        date:row.activity_date,amount:Number(row.amount_minor),turns:Number(row.turns),assetId:row.asset_id,storedMachine:row.source_machine_key,
      });
    }
    const insert = [];
    let duplicates = 0;
    for (const row of rows) {
      let assetId = null;
      const existing = byId.get(row.externalId);
      // Previously imported transactions retain their original attribution even if a mapping or fleet location changes.
      if (existing?.storedMachine!==undefined && existing.storedMachine!==row.machine) {
        throw paymentError('The transaction ID on CSV line '+row.line+' already exists with a different machine identifier.');
      }
      if (existing && existing.storedMachine!==undefined) {
        assetId = existing.assetId;
      } else if (row.machine) {
        const matches = bySerial.get(row.machine);
        assetId = aliases.has(row.machine) ? aliases.get(row.machine) : matches?.length===1 ? matches[0].id : null;
        if (!validAssets.has(assetId)) {
          throw paymentError('Map machine “'+row.machine+'” to a registered machine at this location before importing. CSV line '+row.line+'.');
        }
      }
      const normalized = {...row,assetId,storedMachine:row.machine};
      if (existing) {
        if (!sameTransaction(existing,normalized)) throw paymentError('The transaction ID on CSV line '+row.line+' has conflicting values. No rows were imported.');
        duplicates++;
      } else {
        byId.set(row.externalId,normalized);
        insert.push(normalized);
      }
    }
    const batch = await query(`INSERT INTO payment_imports
      (location_id,imported_by,source_key,connector,imported_at,inserted_rows,duplicate_rows)
      VALUES (?,?,?,?,UTC_TIMESTAMP(),?,?)`,[location.id,user.id,source,connector,insert.length,duplicates],db);
    for (const rows of batches(insert)) {
      await query(`INSERT INTO payment_transactions
        (location_id,import_id,asset_id,source_key,external_id,source_machine_key,activity_date,amount_minor,turns)
        VALUES ${rows.map(()=>'(?,?,?,?,?,?,?,?,?)').join(',')}`,
      rows.flatMap(row=>[location.id,batch.insertId,row.assetId,source,row.externalId,row.machine,row.date,row.amount,row.turns]),db);
    }
    return {id:batch.insertId,inserted:insert.length,duplicates};
  });
}

function capacity(attributes) {
  const specs = typeof attributes==='string' ? JSON.parse(attributes) : attributes;
  for (const [key,value] of Object.entries(specs || {})) {
    if (!/^capacity(?:$|[ (_-])|^rated (?:load|capacity)/i.test(key)) continue;
    const text = String(value)+' '+key;
    const match = /(\d+(?:\.\d+)?)\s*(lb(?:s)?\b|kg\b|cu\.?\s*ft\.?\b|ft³|l(?:iters)?\b)/i.exec(text);
    const amount = Number(match?.[1] ?? (typeof value==='number'?value:NaN));
    if (!(amount>0)) continue;
    const unit = match?.[2] || key;
    if (/\bkg\b/i.test(unit)) return {type:'load',value:amount*2.2046226218};
    if (/\blbs?\b/i.test(unit) || /[_-]lbs?$/i.test(unit)) return {type:'load',value:amount};
    if (/\bcu\.?\s*ft|ft³/i.test(unit)) return {type:'volume',value:amount};
    if (/\bl(?:iters)?\b/i.test(unit)) return {type:'volume',value:amount/28.316846592};
  }
  return null;
}

const median = values=>{
  const sorted = values.toSorted((a,b)=>a-b);
  const middle = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
};

export function machinePerformance(assets,totals,days) {
  const byAsset = new Map(totals.map(row=>[row.asset_id,row]));
  const fleet = assets.map(asset=>{
    const row = byAsset.get(asset.id);
    const net = row ? Number(row.net) : null;
    const turns = row ? Number(row.turns) : null;
    const size = capacity(asset.attributes);
    return {...asset,net,turns,perTurn:turns?net/turns:null,size};
  });
  return fleet.map(asset=>{
    const peers = fleet.filter(peer=>{
      if (peer.current_location===0 || asset.id===peer.id || !asset.category_id || asset.category_id!==peer.category_id || !(peer.turns>0) || !(peer.net>0)) return false;
      if (asset.size && peer.size) {
        return asset.size.type===peer.size.type && Math.abs(asset.size.value-peer.size.value)/asset.size.value<=0.2;
      }
      return asset.model_id && asset.model_id===peer.model_id;
    });
    const benchmark = asset.current_location!==0 && days>=14 && asset.net!==null && peers.length>=2 ? median(peers.map(peer=>peer.net)) : null;
    return {...asset,benchmark,underperforming:benchmark!==null && asset.net<benchmark*underperformThreshold};
  });
}

export function replacementCandidates(asset,catalog) {
  return catalog.filter(model=>model.category_id===asset.category_id && model.id!==asset.model_id)
    .map(model=>{
      const size = capacity(model.attributes);
      const difference = asset.size && size && size.type===asset.size.type ? Math.abs(size.value-asset.size.value)/asset.size.value : null;
      return {...model,difference,incompatible:Boolean(asset.size && size && asset.size.type!==size.type)};
    }).filter(model=>!model.incompatible && (model.difference===null || model.difference<=0.2))
    .sort((a,b)=>(a.difference??Infinity)-(b.difference??Infinity) || a.brand.localeCompare(b.brand) || a.model_number.localeCompare(b.model_number))
    .slice(0,3);
}

export function weekdayPerformance(rows) {
  const byDay = new Map(rows.map(row=>[Number(row.weekday),row]));
  return weekdays.map((label,index)=>{
    const row = byDay.get(index);
    return {label,days:Number(row?.days||0),net:Number(row?.net||0)};
  });
}
