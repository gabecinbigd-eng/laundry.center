import { pool } from '../db.mjs';
import { encompassSandbox, loadSupplierSecret } from '../encompass-sandbox.mjs';

try {
  const adapter=encompassSandbox(await loadSupplierSecret(process.argv[2]));
  const matches=await adapter.searchCatalog(process.argv[3]||'70372702P');
  console.log('Sandbox read succeeded. %d matching parts; %d matching models.',matches.numberOfParts??0,matches.numberOfModels??0);
} finally {
  await pool.end();
}
