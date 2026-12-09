import { pool } from '../db.mjs';
import { queueRenewalReminders } from '../vault-notifications.mjs';
try {
  const origin=new URL(process.env.PUBLIC_URL || 'http://localhost:3000').origin;
  console.log(await queueRenewalReminders(origin));
} finally {
  await pool.end();
}
