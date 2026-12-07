import { readFile } from 'node:fs/promises';
import { pool } from '../db.mjs';

try {
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  for (const statement of schema.split(';').map(value => value.trim()).filter(Boolean)) {
    await pool.query(statement);
  }
  console.log('LaundroCat schema ready.');
} finally {
  await pool.end();
}
