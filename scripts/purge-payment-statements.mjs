import { pool, query } from '../db.mjs';
try {
  const result=await query('DELETE FROM payment_savings_statements WHERE expires_at<=UTC_TIMESTAMP()');
  console.log('Expired payment statements removed:',result.affectedRows);
} finally {
  await pool.end();
}
