import { random } from './auth.mjs';
import { mailConfigured, sendAccountMail } from './account-security.mjs';
import { query } from './db.mjs';

export async function deliverRenewalReminder(job,origin,{db,send=sendAccountMail}={}) {
  const args=[job.document_id,job.renewal_on,job.recipient_id];
  const lease=random();
  const claim=await query(`UPDATE location_document_reminders SET lease=?,lease_until=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 MINUTE),
    attempts=attempts+1 WHERE document_id=? AND renewal_on=? AND recipient_id=? AND sent_at IS NULL
    AND next_attempt_at<=UTC_TIMESTAMP() AND (lease_until IS NULL OR lease_until<=UTC_TIMESTAMP())`,[lease,...args],db);
  if (!claim.affectedRows) return false;
  const [row]=await query(`SELECT j.attempts,d.title,d.renewal_on,l.name AS location,u.email
    FROM location_document_reminders j JOIN location_documents d ON d.id=j.document_id AND d.renewal_on=j.renewal_on
    JOIN locations l ON l.id=d.location_id JOIN memberships m ON m.org_id=l.org_id AND m.user_id=j.recipient_id AND m.role='owner' AND (m.location_scope='all' OR EXISTS (
      SELECT 1 FROM membership_locations ml WHERE ml.user_id=m.user_id AND ml.org_id=m.org_id AND ml.location_id=l.id))
    JOIN users u ON u.id=m.user_id AND u.account_status='active' WHERE j.document_id=? AND j.renewal_on=? AND j.recipient_id=? AND d.archived_at IS NULL
    AND d.renewal_on<=DATE_ADD(UTC_DATE(),INTERVAL d.reminder_days DAY)`,args,db);
  const sent=row && await send(row.email,'LaundroCat document renewal reminder',
    'A document at '+row.location+' needs renewal on '+row.renewal_on+'. Review the document in your workspace:\n'+origin+'/workspace/document-vault',
    'laundrocat-renewal-'+args.join('-'));
  if (sent) {
    await query(`UPDATE location_document_reminders SET sent_at=UTC_TIMESTAMP(),lease=NULL,lease_until=NULL
      WHERE document_id=? AND renewal_on=? AND recipient_id=? AND lease=?`,[...args,lease],db);
  } else {
    const delay=row?Math.min(86400,300*2**Math.min(row.attempts-1,9)):86400;
    await query(`UPDATE location_document_reminders SET next_attempt_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? SECOND),lease=NULL,lease_until=NULL
      WHERE document_id=? AND renewal_on=? AND recipient_id=? AND lease=?`,[delay,...args,lease],db);
  }
  return Boolean(sent);
}

export async function queueRenewalReminders(origin) {
  if (!mailConfigured()) throw new Error('Configure the account email sender before sending vault reminders.');
  await query(`INSERT IGNORE INTO location_document_reminders(document_id,renewal_on,recipient_id,next_attempt_at)
    SELECT d.id,d.renewal_on,m.user_id,UTC_TIMESTAMP() FROM location_documents d JOIN locations l ON l.id=d.location_id
    JOIN memberships m ON m.org_id=l.org_id AND m.role='owner' AND (m.location_scope='all' OR EXISTS (
      SELECT 1 FROM membership_locations ml WHERE ml.user_id=m.user_id AND ml.org_id=m.org_id AND ml.location_id=l.id))
    JOIN users u ON u.id=m.user_id AND u.account_status='active'
    WHERE d.archived_at IS NULL AND d.renewal_on<=DATE_ADD(UTC_DATE(),INTERVAL d.reminder_days DAY)`);
  const jobs=await query(`SELECT j.document_id,j.renewal_on,j.recipient_id FROM location_document_reminders j
    JOIN location_documents d ON d.id=j.document_id AND d.renewal_on=j.renewal_on AND d.archived_at IS NULL
    WHERE j.sent_at IS NULL AND j.next_attempt_at<=UTC_TIMESTAMP() AND (j.lease_until IS NULL OR j.lease_until<=UTC_TIMESTAMP())
    ORDER BY j.next_attempt_at,j.document_id LIMIT 40`);
  let sent=0;
  for (const job of jobs) if (await deliverRenewalReminder(job,origin)) sent++;
  return {processed:jobs.length,sent};
}
