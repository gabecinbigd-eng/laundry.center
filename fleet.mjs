import { query } from './db.mjs';
import { uptimePercentage } from './machine-support.mjs';

export function dateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value<'1000-01-01') return null;
  const date=new Date(value+'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0,10)===value ? value : null;
}
export function todayDate() {
  const parts = new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'})
    .formatToParts(new Date());
  return ['year','month','day'].map(key=>parts.find(part=>part.type===key).value).join('-');
}
export function readPurchase(body) {
  const values = ['price_paid','tax_paid'].map(key=>typeof body[key]==='string'?body[key].trim():'');
  const date=typeof body.purchased_on==='string'?body.purchased_on:'';
  const currency=typeof body.purchase_currency==='string'?body.purchase_currency.trim().toUpperCase():'USD';
  const errors=[];
  if (values.some(value=>value && !/^\d{1,11}(?:\.\d{1,2})?$/.test(value))) errors.push('Enter price and tax as nonnegative amounts with up to two decimal places.');
  if (date && (!dateOnly(date) || date>todayDate())) errors.push('Enter a valid purchase date on or before today.');
  if (!/^[A-Z]{3}$/.test(currency)) errors.push('Enter a three-letter currency code, such as USD.');
  return {errors,record:{price_paid:values[0]||null,tax_paid:values[1]||null,purchased_on:date||null,purchase_currency:currency}};
}

export async function fleetAssets(orgId,{location=null,asset=null}={}) {
  const rows = await query(`SELECT a.id,a.name,a.location_id,COALESCE(l.name,a.location) AS location,a.serial_number,m.slug,
    COALESCE(m.model_number,a.nameplate_model) AS model_number,b.name AS brand,
    COALESCE(se.name,a.nameplate_series) AS series,a.equipment_notes,a.price_paid,a.tax_paid,a.purchased_on,a.purchase_currency,
    l.address_line_1,l.city,l.region,l.postal_code,a.uptime_started_at,
    TIMESTAMPDIFF(SECOND,GREATEST(a.uptime_started_at,UTC_TIMESTAMP()-INTERVAL 30 DAY),UTC_TIMESTAMP()) AS uptime_window_seconds,
    EXISTS(SELECT 1 FROM machine_downtime live_interval WHERE live_interval.active_asset=a.id) AS is_down,
    COALESCE((SELECT SUM(TIMESTAMPDIFF(SECOND,
      GREATEST(d.started_at,a.uptime_started_at,UTC_TIMESTAMP()-INTERVAL 30 DAY),LEAST(COALESCE(d.ended_at,UTC_TIMESTAMP()),UTC_TIMESTAMP())))
      FROM machine_downtime d WHERE d.asset_id=a.id AND d.started_at<UTC_TIMESTAMP()
      AND (d.ended_at IS NULL OR d.ended_at>GREATEST(a.uptime_started_at,UTC_TIMESTAMP()-INTERVAL 30 DAY))),0) AS downtime_seconds
    FROM assets a LEFT JOIN models m ON m.id=a.model_id LEFT JOIN series se ON se.id=m.series_id
    LEFT JOIN brands b ON b.id=COALESCE(se.brand_id,a.nameplate_brand_id)
    LEFT JOIN locations l ON l.id=a.location_id AND l.org_id=a.org_id
    WHERE a.org_id=? AND (? IS NULL OR a.location_id=?) AND (? IS NULL OR a.id=?) ORDER BY a.name,a.id`,
    [orgId,location,location,asset,asset]);
  return rows.map(row=>({...row,uptime:uptimePercentage(row.uptime_window_seconds,row.downtime_seconds)}));
}

const dayMs=86400000;
export function addDays(value,days) {
  return new Date(Date.parse(value+'T00:00:00Z')+days*dayMs).toISOString().slice(0,10);
}
export function addMonths(value,months) {
  const [year,month,day]=value.split('-').map(Number);
  const last=new Date(Date.UTC(year,month+months,0)).getUTCDate();
  return new Date(Date.UTC(year,month-1+months,Math.min(day,last))).toISOString().slice(0,10);
}
function recurrence(cadence) {
  const label=cadence.trim().toLowerCase();
  if (label==='daily') return {days:1};
  if (label==='weekly') return {days:7};
  if (label==='monthly') return {months:1};
  if (label==='every five years') return {months:60};
  if (label==='every two years or sooner') return {months:24};
  if (label==='annually or every 2,000 cycles') return {months:12};
  return null;
}
export function scheduleTask(row) {
  const repeat=recurrence(row.cadence);
  const baseline=row.completed_on || row.purchased_on || row.maintenance_start;
  const due=row.next_due || (repeat && baseline
    ? repeat.days ? addDays(baseline,repeat.days) : addMonths(baseline,repeat.months)
    : null);
  return {...row,due};
}

export async function fleetMaintenance(orgId) {
  const rows=await query(`SELECT a.id AS asset_id,a.name,a.location_id,COALESCE(l.name,a.location) AS location,
    a.maintenance_start,a.purchased_on,m.slug,t.task,t.cadence,t.guidance,s.url,
    am.completed_on,am.next_due
    FROM assets a JOIN models m ON m.id=a.model_id
    JOIN model_maintenance t ON t.model_id=m.id JOIN sources s ON s.id=t.source_id
    LEFT JOIN asset_maintenance am ON am.asset_id=a.id AND am.task=t.task
    LEFT JOIN locations l ON l.id=a.location_id AND l.org_id=a.org_id
    WHERE a.org_id=? ORDER BY a.name,t.sort_order,t.task`,[orgId]);
  return rows.map(scheduleTask);
}

export function maintenanceAlert(tasks,today=todayDate()){
  const horizon=addDays(today,30);
  return {due:tasks.filter(task=>task.due && task.due<=today).length,
    upcoming:tasks.filter(task=>task.due>today && task.due<=horizon).length};
}
