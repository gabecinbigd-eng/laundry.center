import express from 'express';
import QRCode from 'qrcode';
import { random, withinLimit } from './auth.mjs';
import { query } from './db.mjs';
import { locationAllowed, positiveId, scopedSql, workspaceWide } from './location-access.mjs';
import { canViewMerchantPayments, canManageMerchantPayments } from './permissions.mjs';
import { escape as e } from './views.mjs';
import { merchantPaymentStore, minorAmount, paymentEnvironment, publicCode, paymentInput } from './merchant-payments.mjs';
import { externalUrl, merchantProvider, validInternalId } from './merchant-payment-adapters.mjs';
import { merchantPaymentPath, machinePath, invoicePath, money, hidden, sandboxNotice, publicPaymentPage,
  merchantPaymentDashboard } from './merchant-payment-views.mjs';

export const paymentWebhookPath='/payments/webhooks/stripe-connect/sandbox';
const noStore=(req,res,next)=>{
  res.set({'Cache-Control':'private, no-store','X-Robots-Tag':'noindex','Referrer-Policy':'no-referrer'});
  next();
};

async function dashboardData(user,store,read,provider) {
  const m=await store.merchant(user.org_id);
  const api=m?store.adapter(m):provider('stripe_connect',paymentEnvironment);
  if (!m) return {m,api,assets:[],orders:[],payments:[],refunds:[],settlements:[],disputes:[],jobs:[]};
  const where=' WHERE o.org_id=? AND o.merchant_id=? AND o.environment=?';
  const scope=scopedSql(user,'o.location_id'),assetScope=scopedSql(user,'a.location_id');
  const params=[user.org_id,m.id,paymentEnvironment,...scope.values];
  const orderJoin=' JOIN merchant_payment_orders o ON o.id=p.order_id AND o.org_id=p.org_id AND o.environment=p.environment';
  const transactionChild=(tableName,alias)=>read(`SELECT ${alias}.* FROM ${tableName} ${alias}
    JOIN merchant_payment_transactions p ON p.id=${alias}.payment_id AND p.org_id=${alias}.org_id AND p.environment=${alias}.environment`+
    orderJoin+where+scope.sql+` ORDER BY ${alias}.id DESC LIMIT 100`,params);
  const [assets,orders,payments,refunds,disputes,settlements,jobs]=await Promise.all([
    read(`SELECT a.id,a.name,l.name AS location,p.access_code,p.amount_minor,p.enabled FROM assets a JOIN locations l ON l.id=a.location_id AND l.org_id=a.org_id
      LEFT JOIN merchant_payment_points p ON p.asset_id=a.id AND p.org_id=a.org_id AND p.location_id=a.location_id AND p.environment=?
      WHERE a.org_id=?`+assetScope.sql+' ORDER BY l.name,a.name LIMIT 100',[paymentEnvironment,user.org_id,...assetScope.values]),
    read(`SELECT o.*,l.name AS location,i.id AS invoice_id,COALESCE((SELECT SUM(t.captured_minor) FROM merchant_payment_transactions t
      WHERE t.org_id=o.org_id AND t.order_id=o.id AND t.environment=o.environment),0) AS confirmed
      FROM merchant_payment_orders o JOIN locations l ON l.id=o.location_id AND l.org_id=o.org_id
      JOIN merchant_payment_invoices i ON i.order_id=o.id AND i.org_id=o.org_id AND i.environment=o.environment`+where+scope.sql+
      ' ORDER BY o.created_at DESC,o.id DESC LIMIT 100',params),
    read('SELECT p.*,o.location_id,l.name AS location FROM merchant_payment_transactions p'+orderJoin+
      ' JOIN locations l ON l.id=o.location_id AND l.org_id=o.org_id'+where+scope.sql+' ORDER BY p.created_at DESC,p.id DESC LIMIT 100',params),
    transactionChild('merchant_payment_refunds','r'),transactionChild('merchant_payment_disputes','d'),
    workspaceWide(user)?read(`SELECT s.*,(SELECT COUNT(*) FROM merchant_payment_settlement_entries se
        JOIN merchant_payment_external_refs ref ON ref.org_id=se.org_id AND ref.environment=se.environment
          AND ref.merchant_id=s.merchant_id AND ref.external_kind='charge' AND ref.external_id=se.source_reference
        WHERE se.settlement_id=s.id AND se.org_id=s.org_id AND se.environment=s.environment) AS matched_payments
      FROM merchant_payment_settlements s WHERE org_id=? AND merchant_id=? AND environment=?
      ORDER BY arrival_at DESC LIMIT 100`,params):[],
    workspaceWide(user)?read(`SELECT * FROM merchant_payment_jobs WHERE org_id=? AND merchant_id=? AND environment=? AND status<>'done'
      ORDER BY status='exception' DESC,id DESC LIMIT 100`,params):[]
  ]);
  return {m,api,assets,orders,payments,refunds,settlements,disputes,jobs};
}

export function registerMerchantWebhook(app,{origin,store=merchantPaymentStore({origin}),provider=merchantProvider}={}) {
  app.post(paymentWebhookPath,noStore,express.raw({type:'application/json',limit:'256kb'}),async(req,res)=>{
    const api=provider('stripe_connect',paymentEnvironment);
    if (!api?.capabilities.webhooks) return res.sendStatus(503);
    const event=api.run('webhooks',req.body,req.get('stripe-signature'));
    if (!event) return res.sendStatus(400);
    if (!event.ignored) await store.acceptWebhook(event);
    return res.sendStatus(204);
  });
}

export function registerMerchantPayments(app,{origin,privatePage,protectedWrite,read=query,limit=withinLimit,provider=merchantProvider,
  store=merchantPaymentStore({origin,provider,read})}) {
  const root=merchantPaymentPath;
  const sameOrigin=(req,res,next)=>req.headers.origin===origin?next():res.sendStatus(403);
  const allow=(permission)=>(req,res,next)=>permission(req.user)?next():res.sendStatus(403);
  const publicLimit=name=>async(req,res,next)=>
    await limit('merchant-payment:'+name+':'+req.ip,name==='read'?120:12,name==='read'?60:600)?next():res.sendStatus(429);
  const publicError=(res,error)=>{
    if (!error.paymentInput) throw error;
    return res.status(422).page('Check payment details',`<section class="section narrow"><h1>Check payment details</h1><p>${e(error.message)}</p></section>`);
  };
  app.get(machinePath+':code',noStore,publicLimit('read'),async(req,res)=>{
    const point=publicCode(req.params.code)&&await store.point(req.params.code);
    if (!point||!provider(point.provider??'stripe_connect',paymentEnvironment)?.capabilities.hostedCheckout) return res.sendStatus(404);
    return res.page('Machine test checkout',`<section class="section narrow"><h1>${e(point.label)}</h1>${sandboxNotice}
      <p>Test price ${money(point.amount_minor)}</p><form class="panel stack" method="post" action="${machinePath+req.params.code}">
      ${hidden('submission',random())}<button>Continue to test payment</button></form></section>`);
  });
  app.get(machinePath+':code/qr.png',noStore,publicLimit('read'),async(req,res)=>{
    const point=publicCode(req.params.code)&&await store.point(req.params.code);
    if (!point||!provider(point.provider??'stripe_connect',paymentEnvironment)?.capabilities.hostedCheckout) return res.sendStatus(404);
    const qr=await QRCode.toBuffer(origin+machinePath+req.params.code,{width:320,margin:2});
    return res.attachment('laundrocat-machine-test-qr.png').type('png').send(qr);
  });
  app.post(machinePath+':code',noStore,sameOrigin,publicLimit('machine'),async(req,res)=>{
    if (!publicCode(req.params.code)||!publicCode(req.body?.submission)) return res.sendStatus(404);
    try {
      const saved=await store.publicMachineCheckout(req.params.code,req.body.submission);
      if (!saved) return res.sendStatus(404);
      return res.redirect(303,invoicePath+saved.order.public_code+'?payment='+saved.payment.id);
    } catch (error) {return publicError(res,error);}
  });
  app.get(invoicePath+':code',noStore,publicLimit('read'),async(req,res)=>{
    const result=publicCode(req.params.code)&&await store.publicOrder(req.params.code);
    return result?res.page('Sandbox payment',publicPaymentPage(result,req.query.payment)):res.sendStatus(404);
  });
  app.post(invoicePath+':code',noStore,sameOrigin,publicLimit('invoice'),async(req,res)=>{
    const amount=minorAmount(req.body?.amount,50);
    if (!publicCode(req.params.code)||!publicCode(req.body?.submission)||!amount) return res.sendStatus(422);
    try {
      const saved=await store.publicInvoiceCheckout(req.params.code,req.body.submission,amount);
      if (!saved) return res.sendStatus(404);
      return res.redirect(303,invoicePath+saved.order.public_code+'?payment='+saved.payment.id);
    } catch (error) {
      if (!error.paymentInput) throw error;
      const result=await store.publicOrder(req.params.code);
      return result?res.status(422).page('Sandbox payment',publicPaymentPage(result,null,error.message)):res.sendStatus(404);
    }
  });

  app.use(root,noStore,privatePage,allow(canViewMerchantPayments));
  const view=async(req,res,issue='')=>res.page('Merchant payments',merchantPaymentDashboard(req.user,await dashboardData(req.user,store,read,provider),issue));
  app.get(root,(req,res)=>view(req,res));
  const write=(path,perform)=>app.post(root+'/'+path,sameOrigin,protectedWrite,allow(canManageMerchantPayments),async(req,res)=>{
    try {
      const next=await perform(req);
      return res.redirect(303,next||root);
    } catch(error) {
      if (!error.paymentInput) throw error;
      return view(req,res.status(422),error.message);
    }
  });
  write('onboard',async req=>{await store.onboard(req.user.org_id,req.user.id);});
  app.post(root+'/onboarding-link',sameOrigin,protectedWrite,allow(canManageMerchantPayments),async(req,res)=>{
    const url=externalUrl(await store.onboardingUrl(req.user.org_id),'connect.stripe.com');
    if (!url) return view(req,res.status(422),'Merchant provisioning is still pending.');
    return res.page('Continue Stripe onboarding',`<section class="section narrow"><h1>Continue Stripe onboarding</h1>
      ${sandboxNotice}<p><a class="button" rel="noreferrer" href="${e(url)}">Open Stripe onboarding</a></p>
      <p><a href="${root}">Return to merchant payments</a></p></section>`);
  });
  write('reconcile',async req=>{await store.syncMerchant(req.user.org_id,req.user.id);});
  write('machine',async req=>{
    const asset=positiveId(req.body.asset),amount=minorAmount(req.body.amount,50);
    const [row]=asset?await read('SELECT location_id FROM assets WHERE id=? AND org_id=?',[asset,req.user.org_id]):[];
    if (!row?.location_id||!locationAllowed(req.user,row.location_id)||!amount) throw paymentInput('Choose a machine and a test price of at least $0.50.');
    await store.machinePoint(req.user.org_id,row.location_id,asset,amount,req.body.enabled==='yes',req.user.id);
  });
  write('invoice',async req=>{
    const source=positiveId(req.body.service),location=positiveId(req.body.location);
    if (!source||!location||!locationAllowed(req.user,location)) throw paymentInput('Choose a service order at an authorized location.');
    const order=await store.serviceInvoice(req.user.org_id,location,source,req.user.id);
    return invoicePath+order.public_code;
  });
  write('refund',async req=>{
    const location=positiveId(req.body.location),amount=minorAmount(req.body.amount);
    if (!location||!locationAllowed(req.user,location)||!amount||!publicCode(req.body.submission)||!validInternalId(req.body.payment)) {
      throw paymentInput('Choose a payment and a valid refund amount.');
    }
    await store.requestRefund(req.user.org_id,location,req.body.payment,amount,req.body.submission,req.user.id);
  });
}
