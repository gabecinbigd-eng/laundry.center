import { pool } from '../db.mjs';
import { qboSandboxConfig, qboClient } from '../accounting-qbo.mjs';
import { createAccountingStore } from '../accounting-store.mjs';

try {
  const origin=process.env.PUBLIC_URL?new URL(process.env.PUBLIC_URL).origin:null;
  const config=qboSandboxConfig(origin);
  if (!config) throw new Error('Configure the dedicated Intuit sandbox credentials, HTTPS origin and encryption key.');
  const store=createAccountingStore({config,api:qboClient(config)});
  let count=0;
  while (count<100&&await store.tick()) count++;
  console.log('QuickBooks sandbox jobs processed:',count);
} finally {
  await pool.end();
}
