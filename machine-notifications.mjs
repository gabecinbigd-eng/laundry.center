import { random } from './auth.mjs';
import { mailConfigured, sendAccountMail } from './account-security.mjs';
import { query } from './db.mjs';

export async function deliverMachineNotification(orderId,origin,{db,send=sendAccountMail,configured=mailConfigured}={}) {
  if (!configured()) return false;
  const lease = random();
  const claimed = await query(`UPDATE machine_report_notifications
    SET attempts=attempts+1,lease_token=?,lease_until=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 MINUTE)
    WHERE order_id=? AND sent_at IS NULL AND next_attempt_at<=UTC_TIMESTAMP()
      AND (lease_until IS NULL OR lease_until<=UTC_TIMESTAMP())`,[lease,orderId],db);
  if (!claimed.affectedRows) return false;
  const owners = await query(`SELECT DISTINCT u.email,a.name,COALESCE(l.name,a.location) AS location,w.summary,n.attempts
    FROM work_orders w JOIN assets a ON a.id=w.asset_id
    LEFT JOIN locations l ON l.id=a.location_id AND l.org_id=a.org_id
    JOIN memberships m ON m.org_id=a.org_id AND m.role='owner' AND (m.location_scope='all' OR EXISTS (
      SELECT 1 FROM membership_locations ml WHERE ml.user_id=m.user_id AND ml.org_id=m.org_id AND ml.location_id=a.location_id))
    JOIN users u ON u.id=m.user_id AND u.account_status='active'
    JOIN machine_report_notifications n ON n.order_id=w.id
    WHERE w.id=? ORDER BY u.email LIMIT 50`,[orderId],db);
  const details = owners[0];
  const sent = Boolean(details && await send(owners.map(row=>row.email),details.summary+' · Work order #'+orderId,
    `${details.name} · ${details.location}\n${details.summary} #${orderId}\n\n`+
      'Open the workspace to review the report. If you have multiple workspaces, switch to the one that owns this machine.\n'+
      origin+'/workspace#work-order-'+orderId,'laundrocat-machine-report-'+orderId));
  if (sent) {
    await query(`UPDATE machine_report_notifications SET sent_at=UTC_TIMESTAMP(),lease_token=NULL,lease_until=NULL
      WHERE order_id=? AND lease_token=?`,[orderId,lease],db);
  } else {
    const delay = Math.min(86400,300*2**Math.min((details?.attempts ?? 1)-1,9));
    await query(`UPDATE machine_report_notifications SET next_attempt_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? SECOND),
      lease_token=NULL,lease_until=NULL WHERE order_id=? AND lease_token=?`,[delay,orderId,lease],db);
  }
  return sent;
}

export async function retryMachineNotifications(origin) {
  if (!mailConfigured()) throw new Error('Configure the account email sender before processing machine notifications.');
  const jobs = await query(`SELECT order_id FROM machine_report_notifications
    WHERE sent_at IS NULL AND next_attempt_at<=UTC_TIMESTAMP() AND (lease_until IS NULL OR lease_until<=UTC_TIMESTAMP())
    ORDER BY next_attempt_at,order_id LIMIT 40`);
  let sent = 0;
  for (const job of jobs) {
    if (await deliverMachineNotification(job.order_id,origin)) sent++;
  }
  return {processed:jobs.length,sent};
}
