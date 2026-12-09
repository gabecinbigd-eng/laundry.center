import { activeAccount } from './user-subscriptions.mjs';
import { workspaceWide } from './location-access.mjs';
import { random } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { canManageBilling } from './permissions.mjs';
import { csrf } from './user-admin.mjs';
import { escape } from './views.mjs';
import { billingActor, billingConfig, billingReady, checkoutFields, occupiedStaff, parseStripeEvent,
  reconcileStripe, staffLimit, stripe, stripeRedirect, subscriptionPlan, validateStripePrices } from './billing.mjs';

export async function stripeWebhook(req,res) {
  const cfg = billingConfig();
  if (!billingReady(cfg)) return res.sendStatus(503);
  const event = parseStripeEvent(req.body,req.get('Stripe-Signature'),cfg.webhook);
  const live = /^(sk|rk)_live_/.test(cfg.key);
  if (!event || event.livemode!==live) return res.sendStatus(400);
  try {
    await reconcileStripe(event,stripe(cfg),cfg);
    return res.sendStatus(204);
  } catch {
    return res.sendStatus(503);
  }
}

const root = '/workspace/billing';
const seatCount = value => typeof value==='string' && /^(0|[1-9]\d?)$/.test(value) ? Number(value) : null;
const form = (action,user,label,fields='') =>
  `<form method="post" class="panel stack" action="${root}/${action}">${csrf(user)}${fields}<button>${label}</button></form>`;
const seatField = (value,min) => `<label>Paid staff seats<input type="number" name="seats" min="${min}" max="${staffLimit}" value="${value}" required></label>`;
const terminal = new Set(['canceled','incomplete_expired']);
const errors = {
  changed:'Review the current subscription before changing staff seats.',
  seats:'Choose a seat count that covers all current staff members.',
  pending:'Stripe is processing a payment or an earlier change. Open the billing portal to resolve it.',
  provider:'Stripe billing is temporarily unavailable. Try again later.',
};
function go(res,flag) { return res.redirect(303,root+(flag?'?notice='+flag:'')); }

export function registerBillingRoutes(app,{origin,privatePage,protectedWrite}) {
  const billingWrite = (req,res,next) => req.headers.origin===origin && canManageBilling(req.user) ? next() : res.sendStatus(403);
  app.get(root,privatePage,async (req,res)=>{
    if (req.user.role!=='owner' || !workspaceWide(req.user) || !activeAccount(req.user)) return res.sendStatus(403);
    const [org] = await query('SELECT * FROM organizations WHERE id=?',[req.user.org_id]);
    const used = await occupiedStaff(org.id);
    const ready = billingReady(billingConfig());
    const notice = errors[req.query.notice] || (req.query.checkout==='returned'?'Stripe will confirm payment and activate the workspace.':'');
    res.page('Subscription billing',`<section class="section narrow"><h1>Subscription billing</h1>
      <p>$100 one-time setup · $72/month for one owner · Free accounting seats · $2.50/month per staff seat</p>
      <p>Status ${escape(org.plan_status)} · ${used} staff members · ${org.staff_seats} paid staff seats</p>
      ${notice?`<p role="status">${escape(notice)}</p>`:''}
      ${!req.user.email_verified_at?'<p><a href="/account/security">Verify your email to manage billing</a></p>':
        !ready?'<p>Stripe billing is currently unavailable.</p>':
        !org.stripe_subscription || terminal.has(org.plan_status)?
          form('checkout',req.user,'Continue to Stripe Checkout',seatField(Math.max(used,org.staff_seats),used)):
          org.plan_status==='active'?form('seats',req.user,'Update paid staff seats',seatField(org.staff_seats,used)+
            '<p>Increases are prorated and may be charged immediately. Remove staff from Users and permissions before reducing their seats.</p>'):''}
      ${ready && org.stripe_customer && req.user.email_verified_at?form('portal',req.user,'Open Stripe customer portal'):''}
      <p><a href="/workspace">Return to workspace</a></p></section>`);
  });

  app.post(root+'/checkout',protectedWrite,billingWrite,async(req,res)=>{
    const seats = seatCount(req.body?.seats);
    if (seats===null) return go(res,'seats');
    const cfg = billingConfig();
    if (!billingReady(cfg)) return go(res,'provider');
    const api = stripe(cfg);
    try {
      // Persist a stable customer before creating a Checkout Session.
      const initialized = await transaction(async db=>{
        const org = await billingActor(req.user,db);
        if (!org) return false;
        if (!org.stripe_customer) {
          const customer = await api('customers',{email:org.email,'metadata[laundrocat_org]':org.id},'laundrocat-customer-'+org.id);
          await query('UPDATE organizations SET stripe_customer=? WHERE id=?',[customer.id,org.id],db);
        }
        return true;
      });
      if (!initialized) return res.sendStatus(403);
      const prepared = await transaction(async db=>{
        const org = await billingActor(req.user,db);
        if (!org) return {denied:true};
        if (org.stripe_subscription && !terminal.has(org.plan_status)) return {notice:'changed'};
        if (seats < await occupiedStaff(org.id,db)) return {notice:'seats'};
        if (org.stripe_checkout_attempt) return {attempt:org.stripe_checkout_attempt};
        if (org.stripe_checkout) {
          const previous = await api('checkout/sessions/'+org.stripe_checkout);
          if (previous.status==='open') return {url:previous.url};
          if (previous.status==='complete' && (!org.stripe_subscription || previous.subscription!==org.stripe_subscription)) {
            return {notice:'pending'};
          }
        }
        const attempt = random();
        await query(`UPDATE organizations SET stripe_checkout_attempt=?,stripe_attempt_seats=?,
          stripe_attempt_at=UTC_TIMESTAMP() WHERE id=?`,[attempt,seats,org.id],db);
        return {attempt};
      });
      const result = prepared.attempt ? await transaction(async db=>{
        const org = await billingActor(req.user,db);
        if (!org) return {denied:true};
        if (org.stripe_checkout_attempt!==prepared.attempt) return {notice:'changed'};
        let session;
        const age = Date.now()-Date.parse(org.stripe_attempt_at.replace(' ','T')+'Z');
        if (age > 23*60*60*1000) {
          // Recover an uncertain session before Stripe can expire the idempotency key.
          const recent = await api('checkout/sessions?customer='+org.stripe_customer+'&limit=100');
          session = recent.data.find(item=>item.metadata?.laundrocat_attempt===prepared.attempt);
          if (!session && recent.has_more) return {notice:'pending'};
        } else {
          await validateStripePrices(api,cfg);
          const fields = checkoutFields(org,cfg,origin,org.stripe_attempt_seats);
          fields['metadata[laundrocat_attempt]'] = prepared.attempt;
          session = await api('checkout/sessions',fields,'laundrocat-checkout-'+prepared.attempt);
        }
        await query(`UPDATE organizations SET stripe_checkout=COALESCE(?,stripe_checkout),stripe_checkout_attempt=NULL,
          stripe_attempt_seats=NULL,stripe_attempt_at=NULL WHERE id=?`,[session?.id ?? null,org.id],db);
        return session?.url ? {url:session.url} : {notice:'pending'};
      }) : prepared;
      if (result.denied) return res.sendStatus(403);
      if (!result.url) return go(res,result.notice);
      const url = stripeRedirect(result.url,'checkout.stripe.com');
      return externalRedirect(res,url);
    } catch {
      return go(res,'provider');
    }
  });

  app.post(root+'/portal',protectedWrite,billingWrite,async(req,res)=>{
    const cfg = billingConfig();
    if (!billingReady(cfg)) return go(res,'provider');
    try {
      const org = await transaction(db=>billingActor(req.user,db));
      if (!org?.stripe_customer) return res.sendStatus(403);
      const api = stripe(cfg);
      const configuration = await api('billing_portal/configurations/'+cfg.portal);
      if (!configuration.active || configuration.features?.subscription_update?.enabled) return go(res,'provider');
      const session = await api('billing_portal/sessions',{
        customer:org.stripe_customer, configuration:cfg.portal, return_url:origin+root,
      });
      return externalRedirect(res,stripeRedirect(session.url,'billing.stripe.com'));
    } catch {
      return go(res,'provider');
    }
  });

  app.post(root+'/seats',protectedWrite,billingWrite,async(req,res)=>{
    const desired = seatCount(req.body?.seats);
    if (desired===null) return go(res,'seats');
    const cfg = billingConfig();
    if (!billingReady(cfg)) return go(res,'provider');
    const api = stripe(cfg);
    try {
      const result = await transaction(async db=>{
        const org = await billingActor(req.user,db);
        if (!org) return {denied:true};
        if (!org.stripe_subscription || org.plan_status!=='active' || !org.setup_paid) return {notice:'changed'};
        if (desired < await occupiedStaff(org.id,db)) return {notice:'seats'};
        const sub = await api('subscriptions/'+org.stripe_subscription);
        const plan = subscriptionPlan(sub,cfg);
        if (sub.pending_update) return {notice:'pending'};
        if (plan.status!=='active' || sub.customer!==org.stripe_customer || sub.metadata?.laundrocat_org!==String(org.id)) return {notice:'changed'};
        if (plan.seats===desired) return {};
        const item = sub.items.data.find(item=>item.price.id===cfg.staff);
        const fields = {payment_behavior:'pending_if_incomplete',proration_behavior:desired>plan.seats?'always_invoice':'create_prorations'};
        if (item) fields['items[0][id]']=item.id;
        else fields['items[0][price]']=cfg.staff;
        if (desired) fields['items[0][quantity]']=desired;
        else fields['items[0][deleted]']=true;
        const updated = await api('subscriptions/'+sub.id,fields,'laundrocat-seats-'+random());
        const updatedPlan = subscriptionPlan(updated,cfg);
        await query('UPDATE organizations SET plan_status=?,staff_seats=? WHERE id=?',[updatedPlan.status,updatedPlan.seats,org.id],db);
        return updated.pending_update ? {notice:'pending'} : {};
      });
      if (result.denied) return res.sendStatus(403);
      return go(res,result.notice);
    } catch {
      return go(res,'provider');
    }
  });
}

// A same-origin result page avoids a cross-origin redirect directly from a form POST.
function externalRedirect(res,url) {
  return res.page('Continue to Stripe',`<section class="section narrow"><h1>Continue to Stripe</h1>
    <a class="button" href="${escape(url)}">Open Stripe</a></section>`);
}
