import { pool } from '../db.mjs';
import { retryMachineNotifications } from '../machine-notifications.mjs';

try {
  const origin = new URL(process.env.PUBLIC_URL || 'http://localhost:3000').origin;
  console.log(await retryMachineNotifications(origin));
} finally {
  await pool.end();
}
