import { publicOrigin } from '../public-origin.mjs';
import { pool } from '../db.mjs';
import { queueRenewalReminders } from '../vault-notifications.mjs';
try {
  const origin=publicOrigin();
  console.log(await queueRenewalReminders(origin));
} finally {
  await pool.end();
}
