import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { base32, seal, totp, totpMatch, unseal } from '../account-security.mjs';
import { checkoutFields, parseStripeEvent, reconcileStripe, stripeRedirect, subscriptionPlan, validateStripePrices } from '../billing.mjs';
import { canManageBilling, canManageUsers, canOperate, canViewParts, canViewPurchases, permitsStaffSeat } from '../permissions.mjs';
import { login, nextPage, signup } from '../views.mjs';

test('TOTP matches the RFC 6238 SHA-1 vector and rejects stale or replayed codes', () => {
  const secret = base32(Buffer.from('12345678901234567890'));
  assert.equal(totp(secret,1),'287082');
  assert.equal(totpMatch(secret,'287082',null,59000),1);
  assert.equal(totpMatch(secret,'287082',1,59000),null);
  assert.equal(totpMatch(secret,'287082',null,120000),null);
  assert.equal(totpMatch(secret,' 287082',null,59000),null);
});

test('authenticator keys are encrypted and bound to the account or enrollment session', () => {
  const prior = process.env.ACCOUNT_TOTP_KEY;
  process.env.ACCOUNT_TOTP_KEY = '12'.repeat(32);
  try {
    const secret = 'JBSWY3DPEHPK3PXP';
    const sealed = seal(secret,42);
    assert.notEqual(seal(secret,42),sealed);
    assert.equal(unseal(sealed,42),secret);
    assert.throws(()=>unseal(sealed,43));
    assert.throws(()=>unseal(sealed.slice(0,-3),42));
  } finally {
    if (prior===undefined) delete process.env.ACCOUNT_TOTP_KEY;
    else process.env.ACCOUNT_TOTP_KEY=prior;
  }
});

test('account screens preserve invitation and verification paths and reject off-site returns', () => {
  const code = 'a'.repeat(64);
  const invite = '/workspace/invite/'+code;
  assert.equal(nextPage('/account/verify/'+code),'/account/verify/'+code);
  assert.equal(nextPage('//example.com/'),'/workspace');
  assert.match(login('',invite),/Forgot password/);
  assert.match(signup('',invite),/received the invitation/);
  assert.doesNotMatch(signup('',invite),/name="organization"/);
});

test('only a verified owner may bill while paid accounting is read-only and staff requires capacity', () => {
  assert.equal(canManageBilling({role:'owner',email_verified_at:'2026-01-01',paid_workspace:0}),true);
  assert.equal(canManageBilling({role:'owner',paid_workspace:1}),false);
  assert.equal(canManageUsers({role:'owner',paid_workspace:0}),false);
  assert.equal(canViewParts({role:'staff',paid_workspace:0}),false);
  assert.equal(canViewPurchases({role:'accounting',paid_workspace:1}),true);
  assert.equal(canOperate({role:'accounting',paid_workspace:1}),false);
  assert.equal(canManageBilling({role:'accounting',email_verified_at:'2026-01-01'}),false);
  const workspace = {plan_status:'active',setup_paid:1,staff_seats:1};
  assert.equal(permitsStaffSeat(workspace,0,'guest','staff'),true);
  assert.equal(permitsStaffSeat(workspace,1,'guest','staff'),false);
  assert.equal(permitsStaffSeat(workspace,1,'guest','accounting'),true);
  assert.equal(permitsStaffSeat({...workspace,setup_paid:0},0,'guest','staff'),false);
});

const cfg = {owner:'price_owner',setup:'price_setup',staff:'price_staff'};
const price = (id,unit_amount,recurring=true) => ({id,active:true,unit_amount,currency:'usd',
  ...(recurring?{recurring:{interval:'month',interval_count:1,usage_type:'licensed'}}:{type:'one_time'})});
test('Checkout bills one owner, charges setup once and omits free seats from line items', () => {
  const initial = checkoutFields({id:7,stripe_customer:'cus_test',setup_paid:0},cfg,'https://laundrocat.example',3);
  assert.equal(initial['line_items[0][quantity]'],1);
  assert.equal(initial['line_items[1][price]'],cfg.setup);
  assert.equal(initial['line_items[2][price]'],cfg.staff);
  assert.equal(initial['line_items[2][quantity]'],3);
  const renewal = checkoutFields({id:7,stripe_customer:'cus_test',setup_paid:1},cfg,'https://laundrocat.example',0);
  assert.equal(renewal['line_items[1][price]'],undefined);
});

test('billing fails closed on incorrect prices or subscription composition', async () => {
  const prices = {[cfg.owner]:price(cfg.owner,7200),[cfg.staff]:price(cfg.staff,250),[cfg.setup]:price(cfg.setup,10000,false)};
  const api = async path=>prices[path.split('/')[1]];
  await validateStripePrices(api,cfg);
  const sub = {status:'active', items:{data:[{price:prices[cfg.owner],quantity:1},{price:prices[cfg.staff],quantity:6}]}};
  assert.deepEqual(subscriptionPlan(sub,cfg),{status:'active',seats:6});
  assert.deepEqual(subscriptionPlan({...sub,status:'past_due'},cfg),{status:'past_due',seats:6});
  prices[cfg.owner].unit_amount = 7100;
  await assert.rejects(validateStripePrices(api,cfg));
  assert.equal(subscriptionPlan(sub,cfg).status,'invalid_plan');
});

test('webhooks accept the exact signed bytes and reject stale, modified or unsigned payloads', () => {
  const body = Buffer.from(JSON.stringify({id:'evt_test',type:'customer.subscription.updated',data:{object:{}}}));
  const time = 1770000000;
  const mac = createHmac('sha256','mock-key').update(time+'.').update(body).digest('hex');
  const signature = 't='+time+',v1=invalid,v1='+mac;
  assert.equal(parseStripeEvent(body,signature,'mock-key',time*1000).id,'evt_test');
  assert.equal(parseStripeEvent(body,signature,'mock-key',(time+301)*1000),null);
  assert.equal(parseStripeEvent(Buffer.concat([body,Buffer.from(' ')]),signature,'mock-key',time*1000),null);
  assert.equal(parseStripeEvent(body,undefined,'mock-key',time*1000),null);
  assert.throws(()=>stripeRedirect('https://checkout.stripe.com.evil.test/x','checkout.stripe.com'));
});

test('Stripe reconciliation grants access after paid Checkout and handles duplicates and stale events', async () => {
  const org = {id:7,stripe_customer:'cus_test',stripe_checkout:'cs_test',staff_seats:0};
  const events = new Set();
  let providerReads = 0;
  const subscription = {customer:'cus_test', metadata:{laundrocat_org:'7'},status:'active',
    items:{data:[{price:price(cfg.owner,7200),quantity:1},{price:price(cfg.staff,250),quantity:2}]}};
  const api = async path => {
    assert.equal(path,'subscriptions/sub_test');
    providerReads++;
    return subscription;
  };
  const db = {async execute(sql,values) {
    if (sql.startsWith('SELECT * FROM organizations')) {
      return [[...(values[0]===org.stripe_customer?[org]:[])]];
    }
    if (sql.startsWith('INSERT IGNORE INTO stripe_events')) {
      const first = !events.has(values[0]);
      events.add(values[0]);
      return [{affectedRows:Number(first)}];
    }
    if (sql.includes('SET plan_status=')) {
      const [plan_status,staff_seats,stripe_subscription,paid] = values;
      Object.assign(org,{plan_status,staff_seats,stripe_subscription});
      if (paid) org.setup_paid = 1;
      return [{}];
    }
    if (sql.includes('SET stripe_checkout=')) {
      org.stripe_checkout = values[0];
      org.stripe_checkout_attempt = null;
      return [{}];
    }
    assert.fail('Unexpected database statement');
  }};
  const dispatch = (id,type,object) => reconcileStripe({id,type,data:{object}},api,cfg,fn=>fn(db));
  await dispatch('evt_1','customer.subscription.created',{id:'sub_test',customer:'cus_test'});
  assert.equal(org.plan_status,undefined);
  const checkout = {id:'cs_test',subscription:'sub_test',customer:'cus_test',mode:'subscription',
    client_reference_id:'7',payment_status:'paid'};
  await dispatch('evt_unpaid','checkout.session.completed',{...checkout,payment_status:'unpaid'});
  assert.equal(org.setup_paid,undefined);
  await dispatch('evt_2','checkout.session.completed',checkout);
  await dispatch('evt_2','checkout.session.completed',checkout);
  assert.equal(providerReads,1);
  assert.equal(org.plan_status,'active');
  assert.equal(org.staff_seats,2);
  assert.equal(org.setup_paid,1);
  subscription.status = 'canceled';
  await dispatch('evt_3','customer.subscription.deleted',{id:'sub_test',customer:'cus_test'});
  await dispatch('evt_4','customer.subscription.updated',{id:'sub_test',customer:'cus_test',status:'active'});
  assert.equal(org.plan_status,'canceled');
  assert.equal(org.setup_paid,1);
});
