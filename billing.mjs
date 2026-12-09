import { createHmac } from 'node:crypto';
import { safeEqual } from './auth.mjs';
import { query, transaction } from './db.mjs';

export const staffLimit = 99;
export const stripeEvents = new Set(['checkout.session.completed','customer.subscription.created',
  'customer.subscription.updated','customer.subscription.deleted']);
const identity = (id,prefix) => typeof id === 'string' && new RegExp('^'+prefix+'_[a-zA-Z0-9_]+$').test(id);
export const billingConfig = () => ({
  key:process.env.STRIPE_SECRET_KEY, webhook:process.env.STRIPE_WEBHOOK_SECRET,
  owner:process.env.STRIPE_OWNER_PRICE_ID, setup:process.env.STRIPE_SETUP_PRICE_ID,
  staff:process.env.STRIPE_STAFF_PRICE_ID, portal:process.env.STRIPE_PORTAL_CONFIGURATION_ID,
});
export const billingReady = cfg => Boolean(cfg.key && cfg.webhook && identity(cfg.portal,'bpc') &&
  [cfg.owner,cfg.setup,cfg.staff].every(id=>identity(id,'price')) && new Set([cfg.owner,cfg.setup,cfg.staff]).size===3);

export function parseStripeEvent(raw, signature, secret, now = Date.now()) {
  if (!Buffer.isBuffer(raw) || typeof signature !== 'string' || !secret) return null;
  const fields = signature.split(',');
  const time = fields.find(item=>/^t=\d+$/.test(item))?.slice(2);
  if (!time || Math.abs(now / 1000 - Number(time)) > 300) return null;
  const expected = createHmac('sha256',secret).update(time+'.').update(raw).digest('hex');
  if (!fields.some(field=>field.startsWith('v1=') && safeEqual(field.slice(3),expected))) return null;
  try {
    const event = JSON.parse(raw);
    return identity(event?.id,'evt') && typeof event.type==='string' && event.data?.object ? event : null;
  } catch {
    return null;
  }
}

export function stripe(cfg, transport = fetch) {
  return async (path, fields, key) => {
    const body = fields && new URLSearchParams(Object.entries(fields).map(([name,value])=>[name,String(value)]));
    const response = await transport('https://api.stripe.com/v1/'+path,{
      method:body?'POST':'GET', body, signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+cfg.key,'Stripe-Version':'2025-06-30.basil',...(key?{'Idempotency-Key':key}:{})},
    });
    if (!response.ok) throw new Error('Stripe request failed ('+response.status+')');
    return response.json();
  };
}

export const occupiedStaff = async (org,db) => {
  const [row] = await query(`SELECT COUNT(*) AS seats FROM memberships WHERE org_id=?
    AND role IN ('staff','manager','technician','engineer','catalog_manager')`,[org],db);
  return Number(row.seats);
};
export function checkoutFields(workspace,cfg,origin,seats) {
  const fields = {
    mode:'subscription', customer:workspace.stripe_customer, 'payment_method_types[0]':'card',
    success_url:origin+'/workspace/billing?checkout=returned', cancel_url:origin+'/workspace/billing',
    'subscription_data[metadata][laundrocat_org]':workspace.id, client_reference_id:workspace.id,
    'line_items[0][price]':cfg.owner, 'line_items[0][quantity]':1,
  };
  let item = 1;
  if (!workspace.setup_paid) {
    fields['line_items[1][price]'] = cfg.setup;
    fields['line_items[1][quantity]'] = 1;
    item++;
  }
  if (seats) {
    fields[`line_items[${item}][price]`] = cfg.staff;
    fields[`line_items[${item}][quantity]`] = seats;
  }
  return fields;
}

const expectedPrice = (price,id,cents,recurring) => price?.id===id && price.currency==='usd' &&
  price.unit_amount===cents && (recurring ? price.recurring?.interval==='month' && price.recurring.interval_count===1 &&
    price.recurring.usage_type==='licensed' : price.type==='one_time');

export async function validateStripePrices(api,cfg) {
  const [owner,staff,setup] = await Promise.all([cfg.owner,cfg.staff,cfg.setup].map(id=>api('prices/'+id)));
  if (![owner,staff,setup].every(price=>price.active) ||
      !expectedPrice(owner,cfg.owner,7200,true) || !expectedPrice(staff,cfg.staff,250,true) ||
      !expectedPrice(setup,cfg.setup,10000,false)) throw new Error('Stripe price configuration does not match the LaundroCat plan');
}

export function subscriptionPlan(subscription,cfg) {
  const items = subscription.items?.data || [];
  const owner = items.filter(item=>expectedPrice(item.price,cfg.owner,7200,true));
  const staff = items.filter(item=>expectedPrice(item.price,cfg.staff,250,true));
  const seats = staff[0]?.quantity ?? 0;
  if (subscription.items?.has_more || items.length!==owner.length+staff.length ||
    owner.length!==1 || owner[0].quantity!==1 || staff.length>1 ||
    !Number.isInteger(seats) || seats<0 || seats>staffLimit) return {status:'invalid_plan',seats:0};
  const statuses=['active','canceled','past_due','unpaid','trialing','incomplete','incomplete_expired','paused'];
  return {status:statuses.includes(subscription.status)?subscription.status:'invalid_plan',seats};
}

export async function reconcileStripe(event,api,cfg,runTransaction = transaction) {
  if (!stripeEvents.has(event.type)) return;
  const object = event.data.object;
  const checkout = event.type==='checkout.session.completed';
  if (!identity(object.customer,'cus') || !identity(checkout?object.subscription:object.id,'sub')) return;
  await runTransaction(async db=>{
    const [org] = await query('SELECT * FROM organizations WHERE stripe_customer=? FOR UPDATE',[object.customer],db);
    if (!org) return;
    const claimed = await query('INSERT IGNORE INTO stripe_events(id) VALUES (?)',[event.id],db);
    if (!claimed.affectedRows) return;
    const id = checkout ? object.subscription : object.id;
    if (checkout) {
      const attemptMatches = org.stripe_checkout_attempt &&
        object.metadata?.laundrocat_attempt===org.stripe_checkout_attempt;
      const storedMatches = !org.stripe_checkout_attempt && object.id===org.stripe_checkout;
      if ((!attemptMatches && !storedMatches) || object.mode!=='subscription' ||
          object.payment_status!=='paid' || String(org.id)!==object.client_reference_id) return;
    } else if (org.stripe_subscription!==id) {
      // An initial subscription event can precede Checkout completion.
      return;
    }
    const subscription = await api('subscriptions/'+id);
    if (subscription.customer!==org.stripe_customer || subscription.metadata?.laundrocat_org!==String(org.id)) return;
    const plan = subscriptionPlan(subscription,cfg);
    await query(`UPDATE organizations SET plan_status=?,staff_seats=?,stripe_subscription=?,
      setup_paid=IF(?,1,setup_paid) WHERE id=?`,[plan.status,plan.seats,id,checkout,org.id],db);
    if (checkout) await query(`UPDATE organizations SET stripe_checkout=?,stripe_checkout_attempt=NULL,
      stripe_attempt_seats=NULL,stripe_attempt_at=NULL WHERE id=?`,[object.id,org.id],db);
  });
}

export function stripeRedirect(url,host) {
  const parsed = URL.parse(url || '');
  if (parsed?.origin!=='https://'+host || parsed.username || parsed.password) throw new Error('Invalid Stripe redirect');
  return parsed.href;
}

export async function billingActor(session,db) {
  const [org] = await query('SELECT * FROM organizations WHERE id=? FOR UPDATE',[session.org_id],db);
  const [actor] = await query(`SELECT u.email,u.email_verified_at,u.account_status,m.role,m.location_scope FROM users u
    JOIN memberships m ON m.user_id=u.id AND m.org_id=? WHERE u.id=?`,[session.org_id,session.id],db);
  return org && actor?.role==='owner' && actor.account_status==='active' && actor.location_scope==='all' && actor.email_verified_at ? {...org,email:actor.email} : null;
}
