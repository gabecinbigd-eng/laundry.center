import { scopedSql } from './location-access.mjs';
import { random } from './auth.mjs';
import { validCode, validEmail } from './account-security.mjs';
import { query, transaction } from './db.mjs';
import { createWorkOrder } from './service.mjs';

export function parseCustomerReport(body) {
  const {kind,submission} = body || {};
  const details = typeof body?.details==='string' ? body.details.trim() : '';
  const email = typeof body?.email==='string' ? body.email.trim().toLowerCase() : '';
  if (!['problem','refund'].includes(kind) || !validCode(submission) ||
    !details || details.length>1000 || ((email || kind==='refund') && !validEmail(email))) return null;
  return {kind,submission,details,email:email||null};
}

export async function customerReport(code,report,runTransaction=transaction) {
  return runTransaction(async db=>{
    const [asset] = await query('SELECT id FROM assets WHERE support_code=? FOR UPDATE',[code],db);
    if (!asset) return null;
    const [existing] = await query('SELECT order_id FROM machine_customer_reports WHERE asset_id=? AND submission_id=?',
      [asset.id,report.submission],db);
    if (existing) return {orderId:existing.order_id,created:false};
    const summary = report.kind==='refund'?'Customer refund request':'Customer machine problem';
    const orderId = await createWorkOrder(db,asset.id,summary);
    await query('INSERT INTO machine_customer_reports(order_id,asset_id,submission_id,kind,details,customer_email) VALUES (?,?,?,?,?,?)',
      [orderId,asset.id,report.submission,report.kind,report.details,report.email],db);
    await query('INSERT INTO machine_report_notifications(order_id,next_attempt_at) VALUES (?,UTC_TIMESTAMP())',[orderId],db);
    return {orderId,created:true};
  });
}

export async function machineLabel(org,assetId) {
  const [asset] = await query('SELECT id,name,support_code FROM assets WHERE id=? AND org_id=?',[assetId,org]);
  if (asset && !asset.support_code) {
    await query('UPDATE assets SET support_code=? WHERE id=? AND org_id=? AND support_code IS NULL',[random(),assetId,org]);
    return machineLabel(org,assetId);
  }
  return asset;
}

export function uptimePercentage(observed,down) {
  if (!(Number(observed)>0)) return null;
  return Math.round(1000*(1-Math.min(Number(observed),Math.max(0,Number(down)))/Number(observed)))/10;
}

export async function setMachineDowntime(user,assetId,action,reason,runTransaction=transaction) {
  if (!['start','end'].includes(action)) return 'invalid';
  if (action==='start' && (typeof reason!=='string' || !reason.trim() || reason.length>200)) return 'invalid';
  return runTransaction(async db=>{
    const scope=scopedSql(user,'assets.location_id');
    const [asset]=await query('SELECT id FROM assets WHERE id=? AND org_id=?'+scope.sql+' FOR UPDATE',[assetId,user.org_id,...scope.values],db);
    if (!asset) return 'missing';
    const [active] = await query('SELECT id FROM machine_downtime WHERE active_asset=? FOR UPDATE',[assetId],db);
    if (action==='start') {
      if (active) return 'conflict';
      await query('INSERT INTO machine_downtime(asset_id,started_at,started_by,reason) VALUES (?,UTC_TIMESTAMP(),?,?)',
        [assetId,user.id,reason.trim()],db);
    } else {
      if (!active) return 'conflict';
      await query('UPDATE machine_downtime SET ended_at=UTC_TIMESTAMP(),ended_by=? WHERE id=?',
        [user.id,active.id],db);
    }
    return 'saved';
  });
}
