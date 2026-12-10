import { publicOrigin } from '../public-origin.mjs';
import { pool, query } from '../db.mjs';
import { mailConfigured } from '../account-security.mjs';
import { deliverServiceNotification } from '../service-dispatch.mjs';

try {
  if (!mailConfigured()) throw new Error('Configure the account email sender first.');
  const origin=publicOrigin();
  const jobs=await query(`SELECT event_id FROM service_notification_jobs WHERE sent_at IS NULL
    AND next_attempt_at<=UTC_TIMESTAMP() AND (lease_until IS NULL OR lease_until<=UTC_TIMESTAMP())
    ORDER BY next_attempt_at,event_id LIMIT 40`);
  let sent=0;
  for (const {event_id} of jobs) if (await deliverServiceNotification(event_id,origin)) sent++;
  console.log({processed:jobs.length,sent});
} finally {
  await pool.end();
}
