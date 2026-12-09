import { pool } from '../db.mjs';
import { merchantPaymentStore } from '../merchant-payments.mjs';
import { merchantStripeConfig, merchantStripeReady } from '../merchant-payment-adapters.mjs';

try {
  const origin=process.env.PUBLIC_URL?new URL(process.env.PUBLIC_URL).origin:null;
  if (!origin?.startsWith('https://')||!merchantStripeReady(merchantStripeConfig())) {
    throw new Error('Set the HTTPS public origin and the dedicated sandbox credentials before starting the worker.');
  }
  const store=merchantPaymentStore({origin});
  let processed=0;
  while (processed<100&&await store.tick()) processed++;
  console.log('Sandbox payment jobs processed:',processed);
} finally {
  await pool.end();
}
