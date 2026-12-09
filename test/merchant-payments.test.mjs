import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {once} from 'node:events';
import express from 'express';
import test from 'node:test';
import { merchantStripeReady, paymentAdapter, paymentOperations, stripeMerchantSandbox } from '../merchant-payment-adapters.mjs';
import { financialSnapshot, merchantPaymentStore, refundableMinor, remainingMinor } from '../merchant-payments.mjs';
import { paymentWebhookPath, registerMerchantPayments, registerMerchantWebhook } from '../merchant-payment-routes.mjs';

const cfg={key:'sk_test_mock',webhook:'whsec_mock'};
const id='e23a817e-c201-480d-b14a-a3f5ac1ef6b3';
const org=8;
const point='c'.repeat(64);
const submission='b'.repeat(64);
const origin='https://laundrocat.example';
const validSession={id:'cs_test_a',livemode:false,client_reference_id:id,status:'complete',currency:'usd',amount_total:500,payment_intent:'pi_a'};
const payment={id,amount_minor:500,captured_minor:0,refunded_minor:0,fee_minor:null};
const intent={id:'pi_a',livemode:false,currency:'usd',amount:500,amount_received:500,status:'succeeded',
  latest_charge:{amount_refunded:100,balance_transaction:{fee:45,currency:'usd'}}};

test('adapter advertises implemented operations only and rejects live keys and routing of merchant funds',async()=>{
  assert.equal(merchantStripeReady({...cfg,key:'sk_live_mock'}),false);
  assert.equal(stripeMerchantSandbox({...cfg,key:'sk_live_mock'}),null);
  const calls=[];
  const api=stripeMerchantSandbox(cfg,async(url,options)=>{
    calls.push({url,options});
    return Response.json({...validSession,url:'https://checkout.stripe.com/c/pay/test'});
  });
  assert.deepEqual(Object.keys(api.capabilities),paymentOperations);
  assert.equal(api.capabilities.terminalRegistration,false);
  assert.throws(()=>api.run('embeddedCheckout'),/Unsupported/);
  const args={account:'acct_demo',payment:id,amount:500,currency:'USD',label:'Machine test',
    returnUrl:origin+'/pay/invoice/'+point,key:'lc-sandbox-checkout-'+id};
  await assert.rejects(()=>api.run('hostedCheckout',{...args,account:undefined}),/validation/);
  await api.run('hostedCheckout',args);
  await api.run('hostedCheckout',args);
  assert.equal(calls[0].url.hostname,'api.stripe.com');
  assert.equal(calls[0].options.headers['Stripe-Account'],'acct_demo');
  assert.equal(calls[0].options.headers['Idempotency-Key'],calls[1].options.headers['Idempotency-Key']);
  const data=calls[0].options.body.toString();
  assert.match(data,/payment_method_types%5B0%5D=card/);
  assert.doesNotMatch(data,/transfer_data|application_fee|card_number|cvc/);
});

test('reservation includes unresolved attempts, enables split tender and prevents excessive partial refunds',()=>{
  const rows=[{status:'captured',amount_minor:500,captured_minor:500},{status:'checkout',amount_minor:200,captured_minor:0},
    {status:'exception',amount_minor:100,captured_minor:0},{status:'expired',amount_minor:300,captured_minor:0}];
  assert.equal(remainingMinor(1000,rows),200);
  assert.equal(refundableMinor({captured_minor:500,refunded_minor:100},[
    {status:'requested',amount_minor:100},{status:'pending',amount_minor:100},{status:'failed',amount_minor:40},
    {status:'succeeded',amount_minor:100}
  ]),200);
});

test('payment reconciliation requires checkout identity, amount and environment and rejects regressions',()=>{
  assert.deepEqual(financialSnapshot(payment,validSession,intent),{status:'captured',captured:500,refunded:100,fee:45});
  assert.throws(()=>financialSnapshot(payment,{...validSession,client_reference_id:'other'},intent),/reserved payment/);
  assert.throws(()=>financialSnapshot(payment,validSession,{...intent,livemode:true}),/mismatch/);
  assert.throws(()=>financialSnapshot({...payment,captured_minor:500},validSession,{...intent,amount_received:0}),/does not reconcile/);
  assert.throws(()=>financialSnapshot({...payment,captured_minor:500,refunded_minor:150},validSession,intent),/refunds do not reconcile/);
  assert.deepEqual(financialSnapshot(payment,{...validSession,status:'expired',payment_intent:null},null),
    {status:'expired',captured:0,refunded:0,fee:null});
});

const signed=(event,time=Math.floor(Date.now()/1000))=>{
  const bytes=Buffer.from(JSON.stringify(event));
  return [bytes,'t='+time+',v1='+createHmac('sha256',cfg.webhook).update(time+'.').update(bytes).digest('hex')];
};
const validEvent={id:'evt_demo',type:'charge.dispute.created',account:'acct_demo',livemode:false,
  data:{object:{id:'du_demo',description:'untrusted field'}}};

test('raw Stripe signatures, sandbox account identity and event type gate the webhook queue',()=>{
  const api=stripeMerchantSandbox(cfg);
  const [raw,sig]=signed(validEvent);
  assert.deepEqual(api.run('webhooks',raw,sig),{id:'evt_demo',type:'charge.dispute.created',account:'acct_demo',object:'du_demo'});
  assert.equal(api.run('webhooks',Buffer.concat([raw,Buffer.from(' ')]),sig),null);
  assert.equal(api.run('webhooks',...signed(validEvent,1)),null);
  assert.equal(api.run('webhooks',...signed({...validEvent,livemode:true})),null);
  assert.equal(api.run('webhooks',...signed({...validEvent,account:undefined})),null);
});

test('queue retries uncertain provider calls with the same key and stops before the key safety window elapses',async()=>{
  const m={id,provider:'stripe_connect',environment:'sandbox',org_id:org,status:'pending'};
  let job={id:12,kind:'onboard',target_id:id,merchant_id:id,org_id:org,environment:'sandbox',attempts:0,age_seconds:60};
  const requests=[];
  const persisted=[];
  const provider=()=>paymentAdapter('stripe_connect','sandbox',{merchantOnboarding:({key})=>{
    requests.push(key);
    throw new Error('network timeout');
  }});
  const run=async fn=>fn({async execute(sql,args){
    if (sql.includes('TIMESTAMPDIFF')) return [[job]];
    if (sql.startsWith('SELECT * FROM merchant_payment_accounts')) return [[m]];
    if (sql.startsWith('SELECT id FROM merchant_payment_jobs')) return [[{id:12}]];
    if (sql.startsWith('SELECT external_id FROM merchant_payment_external_refs')) return [[]];
    persisted.push({sql,args});
    return [{affectedRows:1}];
  }});
  const store=merchantPaymentStore({run,provider,origin});
  assert.equal(await store.tick(),true);
  job={...job,attempts:1,age_seconds:120};
  assert.equal(await store.tick(),true);
  assert.equal(requests[0],requests[1]);
  assert.ok(persisted.some(record=>record.args[0]==='pending'));
  job={...job,age_seconds:43201};
  assert.equal(await store.tick(),true);
  assert.equal(requests.length,2);
  assert.ok(persisted.some(record=>record.args[0]==='exception'));
  assert.ok(persisted.some(record=>record.sql.includes('INSERT INTO merchant_payment_audit')));
});

test('webhook route verifies raw requests, public machine flow is anonymous and dashboard writes require owners',async()=>{
  const api=stripeMerchantSandbox(cfg);
  const app=express();
  const callbacks=[];
  const store={acceptWebhook:async event=>callbacks.push(event),
    merchant:async()=>null,
    point:async code=>code===point?{label:'Demo machine',amount_minor:500}:null,
    publicMachineCheckout:async(code,key)=>{
      assert.equal(code,point);assert.equal(key,submission);
      return {order:{public_code:point},payment:{id}};
    },
    onboard:async(orgId)=>callbacks.push(orgId),
    onboardingUrl:async()=> 'https://connect.stripe.com/setup/test'
  };
  const provider=()=>api;
  registerMerchantWebhook(app,{origin,store,provider});
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    const role=req.get('Test-Role');
    req.user=role&&{role,id:4,org_id:org,csrf:'csrf',email_verified_at:'today',account_status:'active',paid_workspace:1};
    res.page=(_,html)=>res.send(html);
    next();
  });
  registerMerchantPayments(app,{origin,provider,store,limit:async()=>true,read:async()=>[],
    privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.body?.csrf===req.user?.csrf?next():res.sendStatus(403)});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const call=(path,options={})=>fetch('http://127.0.0.1:'+server.address().port+path,{redirect:'manual',...options});
  const post=(path,role,token,source=origin)=>call(path,{method:'POST',headers:{'Test-Role':role,Origin:source},
    body:new URLSearchParams({csrf:token})});
  try {
    const [bytes,signature]=signed(validEvent);
    assert.equal((await call(paymentWebhookPath,{method:'POST',headers:{'Content-Type':'application/json','Stripe-Signature':'bad'},body:bytes})).status,400);
    assert.equal((await call(paymentWebhookPath,{method:'POST',headers:{'Content-Type':'application/json','Stripe-Signature':signature},body:bytes})).status,204);
    assert.equal(callbacks.length,1);
    const publicPage=await call('/pay/machine/'+point);
    assert.equal(publicPage.status,200);
    assert.match(await publicPage.text(),/Test price/);
    assert.match((await call('/pay/machine/'+point+'/qr.png')).headers.get('content-type'),/image\/png/);
    const checkout=await call('/pay/machine/'+point,{method:'POST',headers:{Origin:origin},body:new URLSearchParams({submission})});
    assert.equal(checkout.status,303);
    assert.match(checkout.headers.get('location'),/^\/pay\/invoice\//);
    assert.equal((await call('/workspace/merchant-payments')).status,401);
    assert.equal((await call('/workspace/merchant-payments',{headers:{'Test-Role':'staff'}})).status,403);
    assert.equal((await post('/workspace/merchant-payments/onboard','accounting','csrf')).status,403);
    assert.equal((await post('/workspace/merchant-payments/onboard','owner','wrong')).status,403);
    assert.equal((await post('/workspace/merchant-payments/onboard','owner','csrf','https://other.example')).status,403);
    assert.equal((await post('/workspace/merchant-payments/onboard','owner','csrf')).status,303);
    assert.equal(callbacks.at(-1),org);
    const onboarding=await post('/workspace/merchant-payments/onboarding-link','owner','csrf');
    assert.equal(onboarding.status,200);
    assert.match(await onboarding.text(),/href="https:\/\/connect.stripe.com\/setup\/test"/);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});

test('invoice reservations stay scoped to the merchant, deduplicate delivery, and prevent overpayment',async()=>{
  const m={id:'merchant',org_id:org,environment:'sandbox',provider:'stripe_connect',status:'ready'};
  const order={id,org_id:org,merchant_id:m.id,public_code:point,location_id:9,environment:'sandbox',
    total_minor:1000,invoice_id:'invoice',service_order_id:15};
  const persisted=[];
  const transactions=[];
  const run=async fn=>fn({async execute(sql,args){
    if (sql.includes('SELECT org_id,merchant_id FROM merchant_payment_orders')) {
      return [args[0]===point?[{org_id:m.org_id,merchant_id:m.id}]:[]];
    }
    if (sql.includes('SELECT * FROM merchant_payment_accounts')) {
      assert.deepEqual(args,[org,m.id,'sandbox']);
      return [[m]];
    }
    if (sql.includes('SELECT o.*,i.id AS invoice_id')) {
      assert.deepEqual(args,[point,org,m.id,'sandbox']);
      return [[order]];
    }
    if (sql.startsWith('SELECT status,total_minor FROM service_orders')) return [[{status:'accepted',total_minor:1000}]];
    if (sql.includes('SELECT * FROM merchant_payment_transactions WHERE org_id=')) {
      assert.deepEqual(args,[org,order.id,'sandbox']);
      return [transactions];
    }
    if (sql.includes('INSERT INTO merchant_payment_transactions')) {
      const [transactionId,, , , , token,amount]=args;
      transactions.push({id:transactionId,submission:token,amount_minor:amount,captured_minor:0,status:'reserved'});
    }
    persisted.push({sql,args});
    return [{affectedRows:1}];
  }});
  const provider=()=>paymentAdapter('stripe_connect','sandbox',{hostedCheckout(){}});
  const store=merchantPaymentStore({origin,run,provider});
  assert.equal(await store.publicInvoiceCheckout('d'.repeat(64),submission,400),null);
  const first=await store.publicInvoiceCheckout(point,submission,400);
  const repeated=await store.publicInvoiceCheckout(point,submission,400);
  assert.equal(first.payment.id,repeated.payment.id);
  await assert.rejects(()=>store.publicInvoiceCheckout(point,submission,500),/different amount/);
  await assert.rejects(()=>store.publicInvoiceCheckout(point,'e'.repeat(64),601),/available balance/);
  const second=await store.publicInvoiceCheckout(point,'e'.repeat(64),600);
  assert.notEqual(second.payment.id,first.payment.id);
  assert.equal(transactions.length,2);
  assert.equal(persisted.filter(row=>row.sql.includes('INSERT INTO merchant_payment_jobs')).length,2);
});
