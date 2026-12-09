import { scopedSql } from './location-access.mjs';
import { query, transaction } from './db.mjs';

export async function serviceHistory(org,user) {
  const scope=user?scopedSql(user,'a.location_id'):{sql:'',values:[]};
  const rows = await query(`SELECT w.id,w.asset_id,w.summary,w.status,w.created_at AS reported_at,
    r.kind AS customer_report,r.customer_email,r.details,e.status AS event_status,e.note,e.created_at
    FROM work_orders w JOIN assets a ON a.id=w.asset_id
    LEFT JOIN work_order_events e ON e.order_id=w.id
    LEFT JOIN machine_customer_reports r ON r.order_id=w.id
    WHERE a.org_id=?${scope.sql} ORDER BY w.id DESC,e.id DESC`,[org,...scope.values]);
  return [...Map.groupBy(rows,row=>row.id).values()].flatMap(events=>{
    const order = events[0];
    const history = events.filter(event=>event.event_status);
    if (order.customer_report) {
      history.push({...order,event_status:'reported',note:order.details,created_at:order.reported_at});
    }
    return history;
  });
}

export async function createWorkOrder(db,assetId,summary) {
  const order = await query('INSERT INTO work_orders(asset_id,summary) VALUES (?,?)',[assetId,summary],db);
  return order.insertId;
}

export async function reportIssue(user, assetId, summary) {
  return transaction(async db => {
    const scope=scopedSql(user,'a.location_id');
    const [asset]=await query('SELECT a.id FROM assets a WHERE a.id=? AND a.org_id=?'+scope.sql+' FOR UPDATE',[assetId,user.org_id,...scope.values],db);
    if (!asset) return false;
    const orderId = await createWorkOrder(db,assetId,summary);
    await query('INSERT INTO work_order_events(order_id,user_id,status,note) VALUES (?,?,?,?)',
      [orderId,user.id,'reported',summary],db);
    return true;
  });
}

export async function advanceOrder(user, orderId, status, note) {
  const prior = { in_progress: 'reported', completed: 'in_progress' }[status];
  if (!['reported', 'in_progress'].includes(prior) || !note) return false;
  return transaction(async db => {
    const scope=scopedSql(user,'a.location_id');
    const result = await query(`UPDATE work_orders w JOIN assets a ON a.id=w.asset_id
      SET w.status=? WHERE w.id=? AND a.org_id=? AND w.status=?${scope.sql}`,[status,orderId,user.org_id,prior,...scope.values],db);
    if (!result.affectedRows) return false;
    await query('INSERT INTO work_order_events(order_id,user_id,status,note) VALUES (?,?,?,?)',
      [orderId, user.id, status, note], db);
    return true;
  });
}
