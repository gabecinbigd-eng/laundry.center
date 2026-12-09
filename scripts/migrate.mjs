import { readFile } from 'node:fs/promises';
import { random } from '../auth.mjs';
import { pool } from '../db.mjs';

try {
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  for (const statement of schema.split(';').map(value => value.trim()).filter(Boolean)) {
    await pool.query(statement);
  }
  while (true) {
    const [assets] = await pool.execute('SELECT id FROM assets WHERE support_code IS NULL LIMIT 250');
    if (!assets.length) break;
    for (const {id} of assets) {
      await pool.execute('UPDATE assets SET support_code=? WHERE id=? AND support_code IS NULL',[random(),id]);
    }
  }
  console.log('LaundroCat schema ready.');
} finally {
  await pool.end();
}
