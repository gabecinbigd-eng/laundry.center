import { publicOrigin } from '../public-origin.mjs';
import { pool } from '../db.mjs';
import { retryMachineNotifications } from '../machine-notifications.mjs';

try {
  const origin = publicOrigin();
  console.log(await retryMachineNotifications(origin));
} finally {
  await pool.end();
}
