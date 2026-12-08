import { readFile } from 'node:fs/promises';
import { pool } from '../db.mjs';
import { idOf } from '../dropship.mjs';
import { ingestSupplier } from '../supplier-import.mjs';

try {
  const vendor=idOf(process.argv[2]);
  if(!vendor||!process.argv[3]) throw new Error('Usage: node scripts/import-supplier-feed.mjs VENDOR_ID PRIVATE_NORMALIZED_JSON');
  const feed=JSON.parse(await readFile(process.argv[3],'utf8'));
  const count=await ingestSupplier(vendor,feed);
  console.log('Processed %d supplier offers.',count);
} finally {await pool.end();}
