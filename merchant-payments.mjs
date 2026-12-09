import { randomUUID } from 'node:crypto';
import { query, transaction } from './db.mjs';
import { digest, random } from './auth.mjs';
import { merchantProvider, providerId, validInternalId } from './merchant-payment-adapters.mjs';

export const paymentEnvironment='sandbox';
export const currency='USD';
export const minorAmount=(value,min=1)=>typeof value==='string'&&/^\d{1,8}$/.test(value)&&Number(value)>=min?Number(value):null;
export const publicCode=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const paymentInput=message=>Object.assign(new Error(message),{paymentInput:true});
const permanent=message=>Object.assign(new Error(message),{permanent:true});
const execute=(db,sql,args=[])=>query(sql,args,db);
const first=async(db,sql,args)=>(await execute(db,sql,args))[0];
const merchantQuery='SELECT * FROM merchant_payment_accounts WHERE org_id=? AND id=? AND environment=?';
const availableStates=new Set(['reserved','checkout','processing','exception']);
const refundStates=new Set(['pending','requires_action','succeeded','failed','canceled']);
const providerMoney=value=>Number.isSafeInteger(value)&&value>=0&&value<=4294967295;
const payoutStates=new Set(['pending','in_transit','paid','failed','canceled']);
const disputeStates=new Set(['warning_needs_response','warning_under_review','warning_closed','needs_response','under_review','won','lost','prevented']);
const typeForPayment = type=>type.startsWith('charge.dispute.')?'dispute':
  type.startsWith('refund.')?'refund':type.startsWith('charge.')?'charge':null;

export function remainingMinor(total,transactions) {
  return Number(total)-transactions.reduce((sum,row)=>{
    if (availableStates.has(row.status)) return sum+Number(row.amount_minor);
    return sum+Number(row.captured_minor);
  },0);
}
export function refundableMinor(payment,refunds) {
  const unresolved=refunds.filter(row=>['requested','pending'].includes(row.status)).reduce((sum,row)=>sum+Number(row.amount_minor),0);
  return Number(payment.captured_minor)-Number(payment.refunded_minor)-unresolved;
}
export function financialSnapshot(payment,session,intent) {
  const validSession=session?.livemode===false && session.client_reference_id===payment.id &&
    session.amount_total===Number(payment.amount_minor) && session.currency==='usd';
  if (!validSession || !['open','complete','expired'].includes(session.status)) throw permanent('Provider Checkout does not match the reserved payment');
  if (!intent) {
    if (session.payment_intent||session.status==='complete'||Number(payment.captured_minor)) throw permanent('Checkout payment intent missing');
    return {status:session.status==='expired'?'expired':'checkout',captured:0,refunded:0,fee:null};
  }
  if (session.payment_intent!==intent.id||intent.livemode!==false||intent.currency!=='usd' ||
    intent.amount!==Number(payment.amount_minor)||!providerMoney(intent.amount_received)) throw permanent('Provider payment amount, identity or mode mismatch');
  const captured=intent.amount_received;
  if (captured>Number(payment.amount_minor)||captured<Number(payment.captured_minor)) throw permanent('Provider capture does not reconcile');
  const charge=intent.latest_charge;
  const refunded=captured?charge?.amount_refunded:0;
  if (!providerMoney(refunded)||refunded>captured||refunded<Number(payment.refunded_minor)) throw permanent('Provider refunds do not reconcile');
  const balance=charge?.balance_transaction;
  // A card fee can lag behind capture. Persist an unknown fee until reconciliation supplies it.
  const fee=balance?.currency==='usd'&&providerMoney(balance.fee)&&balance.fee<=2147483647?balance.fee:payment.fee_minor;
  const status=captured?'captured':session.status==='expired'?'expired':intent.status==='canceled'?'canceled':
    intent.status==='processing'||session.status==='complete'?'processing':'checkout';
  return {status,captured,refunded,fee:fee??null};
}

async function audit(db,m,eventKey,entityKind,entityId,action,detail={},actor=null) {
  await execute(db,`INSERT INTO merchant_payment_audit(org_id,merchant_id,environment,event_key,entity_kind,entity_id,action,actor_id,detail)
    VALUES(?,?,?,?,?,?,?,?,?)`,
  [m.org_id,m.id,m.environment,eventKey,entityKind,entityId,action,actor,JSON.stringify(detail)]).catch(error=>{
    if (error.code!=='ER_DUP_ENTRY') throw error;
  });
}

async function enqueue(db,m,kind,dedupe,target,eventType=null) {
  await execute(db,`INSERT INTO merchant_payment_jobs(org_id,merchant_id,environment,kind,dedupe_key,target_id,event_type,next_attempt_at,created_at)
    VALUES(?,?,?,?,?,?,?,UTC_TIMESTAMP(),UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE id=id`,[m.org_id,m.id,m.environment,kind,dedupe,target,eventType]);
}

async function link(db,m,entityKind,entityId,externalKind,externalId) {
  const local=await localRef(db,m,entityKind,entityId,externalKind);
  if (local) {
    if (local!==externalId) throw permanent('External reference changed for a stable identifier');
    return;
  }
  await execute(db,`INSERT INTO merchant_payment_external_refs(org_id,merchant_id,environment,entity_kind,entity_id,external_kind,external_id,account_binding)
    VALUES(?,?,?,?,?,?,?,?)`,[m.org_id,m.id,m.environment,entityKind,entityId,externalKind,externalId,
    externalKind==='account'?[m.provider,m.environment,externalId].join(':'):null]);
}
const localRef=async(db,m,entity,id,kind)=>(await first(db,`SELECT external_id FROM merchant_payment_external_refs WHERE
  org_id=? AND merchant_id=? AND environment=? AND entity_kind=? AND entity_id=? AND external_kind=?`,
[m.org_id,m.id,m.environment,entity,id,kind]))?.external_id;
const foreignRef=async(db,m,kind,id)=>(await first(db,`SELECT entity_id FROM merchant_payment_external_refs WHERE
  org_id=? AND merchant_id=? AND environment=? AND external_kind=? AND external_id=?`,
[m.org_id,m.id,m.environment,kind,id]))?.entity_id;
const accountRef=(db,m)=>localRef(db,m,'organization',String(m.org_id),'account');

export function merchantPaymentStore({run=transaction,read=query,provider=merchantProvider,origin}={}) {
  const orgMerchant=(db,org,id,locked=false)=>first(db,merchantQuery+(locked?' FOR UPDATE':''),[org,id,paymentEnvironment]);
  const merchant=org=>read('SELECT * FROM merchant_payment_accounts WHERE org_id=? AND provider=? AND environment=?',[org,'stripe_connect',paymentEnvironment]).then(rows=>rows[0]);
  const adapter=m=>provider(m.provider,m.environment);
  const getPoint=async(db,code)=>first(db,`SELECT p.*,a.name AS label,m.provider FROM merchant_payment_points p
    JOIN assets a ON a.id=p.asset_id AND a.org_id=p.org_id AND a.location_id=p.location_id
    JOIN merchant_payment_accounts m ON m.id=p.merchant_id AND m.org_id=p.org_id AND m.environment=p.environment
    WHERE p.access_code=? AND p.environment=? AND p.enabled=1 AND m.status='ready'`,[code,paymentEnvironment]);

  async function onboard(org,actor) {
    if (!provider('stripe_connect',paymentEnvironment)?.capabilities.merchantOnboarding) throw paymentInput('Stripe Connect sandbox is unavailable.');
    return run(async db=>{
      await execute(db,`INSERT INTO merchant_payment_accounts(id,org_id,provider,environment) VALUES(?,?,'stripe_connect',?)
        ON DUPLICATE KEY UPDATE id=id`,[randomUUID(),org,paymentEnvironment]);
      const m=await first(db,`SELECT * FROM merchant_payment_accounts WHERE org_id=? AND provider='stripe_connect' AND environment=? FOR UPDATE`,[org,paymentEnvironment]);
      await enqueue(db,m,'onboard','account',m.id);
      await audit(db,m,'onboard:requested','merchant',m.id,'onboarding_requested',{},actor);
      return m;
    });
  }
  async function onboardingUrl(org) {
    return run(async db=>{
      const found=await merchant(org);
      if (!found) return null;
      const m=await orgMerchant(db,org,found.id,true);
      const account=await accountRef(db,m);
      if (!account||!adapter(m)?.capabilities.merchantOnboarding) return null;
      const response=await adapter(m).run('merchantOnboarding',{account,merchant:m.id,origin});
      return response.url;
    });
  }
  async function syncMerchant(org,actor) {
    const m=await merchant(org);
    if (!m || !adapter(m)) throw paymentInput('Connect a sandbox merchant first.');
    await run(async db=>{
      const found=await orgMerchant(db,org,m.id,true);
      if (!await accountRef(db,found)) throw paymentInput('Merchant provisioning is still pending.');
      const id=randomUUID();
      await enqueue(db,found,'reconcile',id,found.id);
      await audit(db,found,'reconcile:'+id,'merchant',found.id,'reconciliation_requested',{},actor);
    });
  }

  async function machinePoint(org,location,asset,amount,enabled,actor) {
    const found=await merchant(org);
    if (!found||found.status!=='ready'||!adapter(found)?.capabilities.hostedCheckout) throw paymentInput('Finish sandbox merchant onboarding first.');
    return run(async db=>{
      const m=await orgMerchant(db,org,found.id,true);
      if (m.status!=='ready') throw paymentInput('The merchant is not ready for checkout.');
      const target=await first(db,'SELECT id FROM assets WHERE org_id=? AND location_id=? AND id=?',[org,location,asset]);
      if (!target) throw paymentInput('Choose a machine at this location.');
      const previous=await first(db,'SELECT id,location_id FROM merchant_payment_points WHERE org_id=? AND asset_id=? AND environment=?',
        [org,asset,paymentEnvironment]);
      const id=previous?.id??randomUUID();
      if (previous) {
        await execute(db,`UPDATE merchant_payment_points SET amount_minor=?,enabled=?,access_code=IF(location_id=?,access_code,?),location_id=?,merchant_id=? WHERE id=? AND org_id=?`,
        [amount,enabled,location,random(),location,m.id,id,org]);
      } else {
        await execute(db,`INSERT INTO merchant_payment_points
          (id,org_id,location_id,merchant_id,environment,asset_id,access_code,amount_minor,enabled) VALUES(?,?,?,?,?,?,?,?,?)`,
        [id,org,location,m.id,paymentEnvironment,asset,random(),amount,enabled]);
      }
      await audit(db,m,'point:'+randomUUID(),'terminal',id,'machine_checkout_configured',{location,asset,amount,enabled},actor);
    });
  }

  const orderSQL=`SELECT o.*,i.id AS invoice_id FROM merchant_payment_orders o
    LEFT JOIN merchant_payment_invoices i ON i.order_id=o.id AND i.org_id=o.org_id AND i.environment=o.environment`;
  async function addOrder(db,m,data) {
    const id=randomUUID(),code=random(),invoice=randomUUID();
    await execute(db,`INSERT INTO merchant_payment_orders
      (id,org_id,location_id,merchant_id,environment,customer_id,machine_point_id,service_order_id,public_code,submission_key,label,total_minor)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,[id,m.org_id,data.location,m.id,m.environment,data.customer??null,data.point??null,
      data.source??null,code,data.submission??null,data.label,data.total]);
    await execute(db,'INSERT INTO merchant_payment_invoices(id,org_id,environment,order_id) VALUES(?,?,?,?)',[invoice,m.org_id,m.environment,id]);
    await audit(db,m,'order:'+id,'order',id,'invoice_created',{invoice,total:data.total},data.actor);
    return {id,org_id:m.org_id,location_id:data.location,merchant_id:m.id,environment:m.environment,public_code:code,
      invoice_id:invoice,total_minor:data.total,label:data.label};
  }
  async function serviceInvoice(org,location,source,actor) {
    const found=await merchant(org);
    if (!found||found.status!=='ready'||!adapter(found)?.capabilities.hostedCheckout) throw paymentInput('Finish sandbox merchant onboarding first.');
    return run(async db=>{
      const m=await orgMerchant(db,org,found.id,true);
      if (m.status!=='ready') throw paymentInput('The merchant is not ready for checkout.');
      const old=await first(db,orderSQL+' WHERE o.org_id=? AND o.location_id=? AND o.environment=? AND o.service_order_id=?',
        [org,location,m.environment,source]);
      if (old) return old;
      const order=await first(db,`SELECT o.id,o.customer,o.customer_email,o.total_minor,o.status,t.currency
        FROM service_orders o JOIN locations l ON l.id=o.location_id AND l.org_id=?
        JOIN service_templates t ON t.id=o.template_id AND t.location_id=l.id WHERE l.id=? AND o.id=? FOR UPDATE`,[org,location,source]);
      const amount=minorAmount(String(order?.total_minor),50);
      if (!order||!amount||order.currency!=='USD'||order.status==='canceled') throw paymentInput('Choose a priced USD service order at this location.');
      const email=order.customer_email?.trim().toLowerCase()||null;
      const existing=email&&await first(db,`SELECT id FROM merchant_payment_customers WHERE org_id=? AND environment=? AND email=?`,
        [org,m.environment,email]);
      const customer=existing?.id??randomUUID();
      if (!existing) await execute(db,`INSERT INTO merchant_payment_customers(id,org_id,environment,display_name,email) VALUES(?,?,?,?,?)`,
        [customer,org,m.environment,order.customer,email]);
      return addOrder(db,m,{location,source,customer,label:'Laundry service order',total:amount,actor});
    });
  }

  async function reserve(db,m,order,submission,amount) {
    const rows=await execute(db,'SELECT * FROM merchant_payment_transactions WHERE org_id=? AND order_id=? AND environment=? FOR UPDATE',
      [m.org_id,order.id,m.environment]);
    const existing=rows.find(row=>row.submission===submission);
    if (existing) {
      if (Number(existing.amount_minor)!==amount) throw paymentInput('This checkout was already submitted with a different amount.');
      return existing;
    }
    if (amount<50||amount>remainingMinor(order.total_minor,rows)) throw paymentInput('Choose an amount between $0.50 and the available balance.');
    const id=randomUUID();
    await execute(db,`INSERT INTO merchant_payment_transactions(id,org_id,order_id,merchant_id,environment,submission,amount_minor)
      VALUES(?,?,?,?,?,?,?)`,[id,m.org_id,order.id,m.id,m.environment,submission,amount]);
    await enqueue(db,m,'checkout',id,id);
    await audit(db,m,'payment:reserve:'+id,'payment',id,'payment_reserved',{order:order.id,invoice:order.invoice_id,amount});
    return {id,amount_minor:amount,status:'reserved'};
  }
  async function publicMachineCheckout(pointCode,submission) {
    return run(async db=>{
      const point=await getPoint(db,pointCode);
      if (!point) return null;
      const m=await orgMerchant(db,point.org_id,point.merchant_id,true);
      const current=await getPoint(db,pointCode);
      if (!current||!adapter(m)?.capabilities.hostedCheckout||m.status!=='ready') return null;
      const submissionKey=digest(pointCode+submission);
      const old=await first(db,orderSQL+' WHERE o.org_id=? AND o.machine_point_id=? AND o.submission_key=? AND o.environment=?',
        [m.org_id,point.id,submissionKey,m.environment]);
      const order=old??await addOrder(db,m,{location:current.location_id,point:current.id,submission:submissionKey,
        label:current.label,total:Number(current.amount_minor)});
      return {order,payment:await reserve(db,m,order,submission,Number(order.total_minor))};
    });
  }
  async function publicInvoiceCheckout(code,submission,amount) {
    return run(async db=>{
      const match=await first(db,`SELECT org_id,merchant_id FROM merchant_payment_orders
        WHERE public_code=? AND environment=? AND machine_point_id IS NULL`,[code,paymentEnvironment]);
      if (!match) return null;
      const m=await orgMerchant(db,match.org_id,match.merchant_id,true);
      if (!adapter(m)?.capabilities.hostedCheckout||m.status!=='ready') return null;
      const order=await first(db,orderSQL+' WHERE o.public_code=? AND o.org_id=? AND o.merchant_id=? AND o.environment=? FOR UPDATE',
        [code,m.org_id,m.id,m.environment]);
      if (!order) return null;
      if (order.service_order_id) {
        const source=await first(db,`SELECT status,total_minor FROM service_orders WHERE id=? AND location_id=?`,
          [order.service_order_id,order.location_id]);
        if (!source||source.status==='canceled'||Number(source.total_minor)!==Number(order.total_minor)) {
          throw paymentInput('The service order price or status changed. Contact the store before paying.');
        }
      }
      return {order,payment:await reserve(db,m,order,submission,amount)};
    });
  }
  async function publicOrder(code) {
    const [order]=await read(orderSQL+' WHERE o.public_code=? AND o.environment=?',[code,paymentEnvironment]);
    if (!order) return null;
    const payments=await read(`SELECT id,amount_minor,captured_minor,refunded_minor,status,checkout_url FROM merchant_payment_transactions
      WHERE org_id=? AND order_id=? AND environment=? ORDER BY created_at DESC,id DESC`,[order.org_id,order.id,order.environment]);
    return {order,payments,remaining:Math.max(0,remainingMinor(order.total_minor,payments))};
  }
  async function requestRefund(org,location,paymentId,amount,submission,actor) {
    const [found]=await read(`SELECT p.merchant_id FROM merchant_payment_transactions p JOIN merchant_payment_orders o ON o.id=p.order_id
      AND o.org_id=p.org_id AND o.environment=p.environment WHERE p.id=? AND p.org_id=? AND p.environment=? AND o.location_id=?`,
    [paymentId,org,paymentEnvironment,location]);
    if (!found) throw paymentInput('Payment was not found.');
    await run(async db=>{
      const m=await orgMerchant(db,org,found.merchant_id,true);
      if (!adapter(m)?.capabilities.refund) throw paymentInput('Refunds are unavailable.');
      const payment=await first(db,'SELECT * FROM merchant_payment_transactions WHERE id=? AND org_id=? AND environment=? FOR UPDATE',
        [paymentId,org,m.environment]);
      const refunds=await execute(db,'SELECT * FROM merchant_payment_refunds WHERE org_id=? AND payment_id=? AND environment=?',
        [org,payment.id,m.environment]);
      const same=refunds.find(row=>row.submission===submission);
      if (same) {
        if (Number(same.amount_minor)!==amount) throw paymentInput('This refund was submitted with a different amount.');
        return;
      }
      const disputed=await first(db,`SELECT id FROM merchant_payment_disputes WHERE org_id=? AND payment_id=? AND environment=?
        AND status NOT IN ('won','warning_closed','prevented') LIMIT 1`,[org,payment.id,m.environment]);
      if (disputed||amount>refundableMinor(payment,refunds)||payment.status!=='captured') throw paymentInput('That refund exceeds the available undisputed amount.');
      const refund=randomUUID();
      await execute(db,`INSERT INTO merchant_payment_refunds(id,org_id,payment_id,environment,amount_minor,submission)
        VALUES(?,?,?,?,?,?)`,[refund,org,payment.id,m.environment,amount,submission]);
      await enqueue(db,m,'refund',refund,refund);
      await audit(db,m,'refund:requested:'+refund,'refund',refund,'refund_requested',{payment:payment.id,amount},actor);
    });
  }

  async function acceptWebhook(notice) {
    const [m]=await read(`SELECT m.* FROM merchant_payment_external_refs r JOIN merchant_payment_accounts m
      ON m.id=r.merchant_id AND m.org_id=r.org_id AND m.environment=r.environment
      WHERE r.external_kind='account' AND r.external_id=? AND r.environment=? AND m.provider='stripe_connect'`,
    [notice.account,paymentEnvironment]);
    if (!m) return false;
    await run(async db=>enqueue(db,m,'webhook',notice.id,notice.object,notice.type));
    return true;
  }

  const paymentById=(db,m,id)=>first(db,'SELECT * FROM merchant_payment_transactions WHERE id=? AND merchant_id=? AND org_id=? AND environment=? FOR UPDATE',
    [id,m.id,m.org_id,m.environment]);

  async function resolvePayment(db,m,api,account,job) {
    const object=job.target_id;
    if (job.event_type.startsWith('checkout.session.')) {
      return paymentById(db,m,await foreignRef(db,m,'checkout',object)??'');
    }
    const type=typeForPayment(job.event_type);
    if (type==='charge') {
      const knownCharge=await foreignRef(db,m,'charge',object);
      if (knownCharge) return paymentById(db,m,knownCharge);
    }
    const data=type?await api.run('paymentStatus',{account,type,object}):null;
    const intentId=data?.payment_intent??(!type?object:null);
    if (!providerId(intentId,'pi')) return null;
    const known=await foreignRef(db,m,'intent',intentId);
    if (known) return paymentById(db,m,known);
    const intent=await api.run('paymentStatus',{account,intent:intentId});
    const candidate=intent.metadata?.laundrocat_payment;
    if (!validInternalId(candidate)) return null;
    const payment=await paymentById(db,m,candidate);
    if (!payment) return null;
    const sessionId=await localRef(db,m,'payment',payment.id,'checkout');
    if (!sessionId) return null;
    const session=await api.run('paymentStatus',{account,session:sessionId});
    return session.payment_intent===intentId?payment:null;
  }

  async function applyRefund(db,m,payment,row,job) {
    if (!providerId(row.id,'re')||!providerMoney(row.amount)||row.amount<1||row.currency!=='usd'||!refundStates.has(row.status)) {
      throw permanent('Invalid provider refund report');
    }
    let id=await foreignRef(db,m,'refund',row.id);
    const status=row.status==='requires_action'?'pending':row.status;
    if (!id) {
      id=randomUUID();
      await execute(db,`INSERT INTO merchant_payment_refunds(id,org_id,payment_id,environment,amount_minor,submission,status)
        VALUES(?,?,?,?,?,?,?)`,[id,m.org_id,payment.id,m.environment,row.amount,random(),status]);
      await link(db,m,'refund',id,'refund',row.id);
    } else {
      const stored=await first(db,`SELECT payment_id,amount_minor,status FROM merchant_payment_refunds WHERE id=? AND org_id=? AND environment=?`,
        [id,m.org_id,m.environment]);
      if (stored.payment_id!==payment.id||Number(stored.amount_minor)!==row.amount) throw permanent('Refund reference mismatch');
      if (stored.status===status) return;
      await execute(db,'UPDATE merchant_payment_refunds SET status=? WHERE id=? AND org_id=? AND environment=?',[status,id,m.org_id,m.environment]);
    }
    await audit(db,m,'job:'+job.id+':refund:'+id,'refund',id,'refund_reconciled',{payment:payment.id,status,amount:row.amount});
  }
  async function applyDispute(db,m,payment,row,job) {
    if (!providerId(row.id,'du')||!providerMoney(row.amount)||row.amount<1||row.currency!=='usd'||!disputeStates.has(row.status)) {
      throw permanent('Invalid provider dispute report');
    }
    let id=await foreignRef(db,m,'dispute',row.id);
    if (!id) {
      id=randomUUID();
      await execute(db,`INSERT INTO merchant_payment_disputes(id,org_id,payment_id,environment,amount_minor,status) VALUES(?,?,?,?,?,?)`,
        [id,m.org_id,payment.id,m.environment,row.amount,row.status]);
      await link(db,m,'dispute',id,'dispute',row.id);
    } else {
      const stored=await first(db,'SELECT * FROM merchant_payment_disputes WHERE id=? AND org_id=? AND environment=?',[id,m.org_id,m.environment]);
      if (stored.payment_id!==payment.id) throw permanent('Dispute reference mismatch');
      if (stored.status===row.status&&Number(stored.amount_minor)===row.amount) return;
      await execute(db,'UPDATE merchant_payment_disputes SET amount_minor=?,status=? WHERE id=? AND org_id=? AND environment=?',
        [row.amount,row.status,id,m.org_id,m.environment]);
    }
    await audit(db,m,'job:'+job.id+':dispute:'+id,'dispute',id,'dispute_reconciled',{payment:payment.id,status:row.status,amount:row.amount});
  }
  async function applySettlement(db,m,api,account,row,job) {
    if (!providerId(row.id,'po')||!Number.isSafeInteger(row.amount)||!/^[a-z]{3}$/.test(row.currency)||!payoutStates.has(row.status)||
      !Number.isInteger(row.arrival_date)||row.arrival_date<0||row.arrival_date>253402214400) throw permanent('Invalid provider settlement report');
    let id=await foreignRef(db,m,'payout',row.id);
    const arrival=new Date(row.arrival_date*1000).toISOString().slice(0,19).replace('T',' ');
    if (!id) {
      id=randomUUID();
      await execute(db,`INSERT INTO merchant_payment_settlements(id,org_id,merchant_id,environment,amount_minor,currency,status,arrival_at)
        VALUES(?,?,?,?,?,?,?,?)`,[id,m.org_id,m.id,m.environment,row.amount,row.currency.toUpperCase(),row.status,arrival]);
      await link(db,m,'settlement',id,'payout',row.id);
    } else {
      const stored=await first(db,'SELECT * FROM merchant_payment_settlements WHERE id=? AND org_id=? AND environment=?',[id,m.org_id,m.environment]);
      if (stored.currency!==row.currency.toUpperCase()) throw permanent('Settlement currency changed');
      if (stored.status!==row.status||Number(stored.amount_minor)!==row.amount||stored.arrival_at!==arrival) {
        await execute(db,'UPDATE merchant_payment_settlements SET amount_minor=?,status=?,arrival_at=? WHERE id=? AND org_id=? AND environment=?',
          [row.amount,row.status,arrival,id,m.org_id,m.environment]);
      }
    }
    let balance=null;
    let reconciliation=row.automatic===true?'waiting':'unavailable';
    if (row.automatic===true&&row.reconciliation_status==='completed'&&api.capabilities.settlementEntries) {
      const entries=await api.run('settlementEntries',{account,payout:row.id});
      let net=0;
      for (const entry of entries) {
        if (!providerId(entry.id,'txn')||entry.currency!==row.currency||
          ![entry.amount,entry.fee,entry.net].every(Number.isSafeInteger)||entry.amount-entry.fee!==entry.net) {
          throw permanent('Invalid provider payout entry');
        }
        if (entry.source===row.id) continue;
        net+=entry.net;
        if (!Number.isSafeInteger(net)) throw permanent('Payout entry total exceeds supported range');
        if (await foreignRef(db,m,'balance_entry',entry.id)) continue;
        const localId=randomUUID();
        const source=typeof entry.source==='string'&&/^[a-z]{2,12}_[A-Za-z0-9_]{1,85}$/.test(entry.source)?entry.source:null;
        await execute(db,`INSERT INTO merchant_payment_settlement_entries(id,org_id,settlement_id,environment,source_reference,
          currency,gross_minor,fee_minor,net_minor) VALUES(?,?,?,?,?,?,?,?,?)`,
        [localId,m.org_id,id,m.environment,source,row.currency.toUpperCase(),entry.amount,entry.fee,entry.net]);
        await link(db,m,'settlement_entry',localId,'balance_entry',entry.id);
      }
      balance=net;
      reconciliation=net===row.amount?'matched':'exception';
    }
    await execute(db,`UPDATE merchant_payment_settlements SET reconciliation=?,reconciled_net_minor=?
      WHERE id=? AND org_id=? AND environment=?`,[reconciliation,balance,id,m.org_id,m.environment]);
    await audit(db,m,'job:'+job.id+':settlement:'+id,'settlement',id,'settlement_reconciled',
      {status:row.status,amount:row.amount,currency:row.currency,reconciliation,balance});
  }
  async function syncPayment(db,m,api,account,payment,job) {
    const id=await localRef(db,m,'payment',payment.id,'checkout');
    if (!id) throw new Error('Checkout reference is not yet available');
    const session=await api.run('paymentStatus',{account,session:id});
    if (session.id!==id) throw permanent('Checkout reference mismatch');
    const intent=session.payment_intent?await api.run('paymentStatus',{account,intent:session.payment_intent}):null;
    const snapshot=financialSnapshot(payment,session,intent);
    if (intent) {
      await link(db,m,'payment',payment.id,'intent',intent.id);
      if (snapshot.captured&&providerId(intent.latest_charge?.id,'ch')) await link(db,m,'payment',payment.id,'charge',intent.latest_charge.id);
      const refunds=snapshot.captured?await api.run('refundHistory',{account,intent:intent.id}):[];
      const succeeded=refunds.filter(row=>row.status==='succeeded').reduce((sum,row)=>sum+row.amount,0);
      const pending=refunds.filter(row=>['pending','requires_action'].includes(row.status)).reduce((sum,row)=>sum+row.amount,0);
      if (snapshot.refunded<succeeded || snapshot.refunded>succeeded+pending || succeeded<Number(payment.refunded_minor)) {
        throw new Error('Refund totals are still reconciling');
      }
      snapshot.refunded=succeeded;
      for (const row of refunds) await applyRefund(db,m,payment,row,job);
      if (snapshot.captured) {
        const disputes=await api.run('chargebacks',{account,intent:intent.id});
        for (const row of disputes) await applyDispute(db,m,payment,row,job);
      }
    }
    await execute(db,`UPDATE merchant_payment_transactions SET status=?,captured_minor=?,refunded_minor=?,fee_minor=?,
      checkout_url=CASE WHEN ?='checkout' THEN checkout_url ELSE NULL END,last_exception=NULL WHERE id=? AND org_id=? AND environment=?`,
    [snapshot.status,snapshot.captured,snapshot.refunded,snapshot.fee,snapshot.status,payment.id,m.org_id,m.environment]);
    if (payment.status!==snapshot.status||Number(payment.captured_minor)!==snapshot.captured||
      Number(payment.refunded_minor)!==snapshot.refunded||payment.fee_minor!==snapshot.fee) {
      await audit(db,m,'job:'+job.id+':payment:'+payment.id,'payment',payment.id,'payment_reconciled',snapshot);
    }
  }
  async function merchantStatus(db,m,api,account,job) {
    const next=await api.run('merchantStatus',{account});
    const status=next.ready?'ready':next.submitted?'restricted':'onboarding';
    if (m.status===status) return;
    await execute(db,'UPDATE merchant_payment_accounts SET status=? WHERE id=? AND org_id=? AND environment=?',
      [status,m.id,m.org_id,m.environment]);
    await audit(db,m,'job:'+job.id+':merchant','merchant',m.id,'merchant_status_changed',{status});
  }
  async function runJob(db,m,job) {
    const api=adapter(m);
    if (!api||api.environment!==paymentEnvironment) throw new Error('Sandbox provider credentials are unavailable');
    const idempotency='lc-sandbox-'+job.kind+'-'+job.target_id;
    const account=await accountRef(db,m);
    if (job.kind==='onboard') {
      if (account) return;
      const entry=await api.run('merchantOnboarding',{merchant:m.id,key:idempotency});
      await link(db,m,'organization',String(m.org_id),'account',entry.account);
      await execute(db,'UPDATE merchant_payment_accounts SET status=? WHERE id=? AND org_id=? AND environment=?',
        ['onboarding',m.id,m.org_id,m.environment]);
      await audit(db,m,'job:'+job.id+':merchant','merchant',m.id,'merchant_provisioned');
      return;
    }
    if (!account) throw new Error('Merchant account reference is unavailable');
    if (job.kind==='checkout') {
      const payment=await paymentById(db,m,job.target_id);
      if (!payment||payment.status!=='reserved'||m.status!=='ready') throw permanent('Payment reservation or merchant readiness changed');
      const order=await first(db,orderSQL+' WHERE o.id=? AND o.org_id=? AND o.merchant_id=? AND o.environment=?',
        [payment.order_id,m.org_id,m.id,m.environment]);
      if (!order) throw permanent('Order reference is unavailable');
      if (order.service_order_id) {
        const source=await first(db,'SELECT status,total_minor FROM service_orders WHERE id=? AND location_id=?',
          [order.service_order_id,order.location_id]);
        if (!source||source.status==='canceled'||Number(source.total_minor)!==Number(order.total_minor)) {
          throw permanent('Service order is canceled or its price changed');
        }
      }
      const returned=origin+'/pay/invoice/'+order.public_code;
      const checkout=await api.run('hostedCheckout',{account,payment:payment.id,amount:Number(payment.amount_minor),
        currency,label:order.label,returnUrl:returned,key:idempotency});
      await link(db,m,'payment',payment.id,'checkout',checkout.id);
      await execute(db,`UPDATE merchant_payment_transactions SET checkout_url=?,status='checkout' WHERE id=? AND org_id=? AND environment=?`,
        [checkout.url,payment.id,m.org_id,m.environment]);
      await audit(db,m,'job:'+job.id+':checkout','payment',payment.id,'hosted_checkout_created');
      return;
    }
    if (job.kind==='refund') {
      const refund=await first(db,'SELECT * FROM merchant_payment_refunds WHERE id=? AND org_id=? AND environment=? FOR UPDATE',
        [job.target_id,m.org_id,m.environment]);
      const payment=refund&&await paymentById(db,m,refund.payment_id);
      const intent=payment&&await localRef(db,m,'payment',payment.id,'intent');
      if (!refund||!intent) throw permanent('Refund payment reference is unavailable');
      const external=await api.run('refund',{account,intent,refund:refund.id,amount:Number(refund.amount_minor),key:idempotency});
      await link(db,m,'refund',refund.id,'refund',external.id);
      // Keep the local reservation until a canonical snapshot updates both refund and payment totals together.
      await audit(db,m,'job:'+job.id+':refund_submitted','refund',refund.id,'refund_submitted',{payment:payment.id});
      await enqueue(db,m,'reconcile','refund:'+refund.id,payment.id);
      return;
    }
    if (job.kind==='reconcile') {
      if (job.target_id===m.id) {
        await merchantStatus(db,m,api,account,job);
        for (const row of await api.run('settlements',{account})) await applySettlement(db,m,api,account,row,job);
        const payments=await execute(db,`SELECT id FROM merchant_payment_transactions WHERE org_id=? AND merchant_id=? AND environment=?
          AND (status IN ('checkout','processing','exception') OR created_at>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 30 DAY))`,
        [m.org_id,m.id,m.environment]);
        for (const {id} of payments) await enqueue(db,m,'reconcile',job.id+':'+id,id);
      } else {
        const payment=await paymentById(db,m,job.target_id);
        if (payment&&await localRef(db,m,'payment',payment.id,'checkout')) await syncPayment(db,m,api,account,payment,job);
      }
      return;
    }
    if (job.event_type==='account.updated') return merchantStatus(db,m,api,account,job);
    if (job.event_type.startsWith('payout.')) return applySettlement(db,m,api,account,await api.run('settlements',{account,id:job.target_id}),job);
    const payment=await resolvePayment(db,m,api,account,job);
    if (payment) await syncPayment(db,m,api,account,payment,job);
  }

  async function tick() {
    const lease=random();
    const jobs=await run(async db=>{
      const job=await first(db,`SELECT *,TIMESTAMPDIFF(SECOND,created_at,UTC_TIMESTAMP()) AS age_seconds FROM merchant_payment_jobs
        WHERE environment=? AND ((status='pending' AND next_attempt_at<=UTC_TIMESTAMP())
          OR (status='running' AND lease_until<=UTC_TIMESTAMP())) ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE`,[paymentEnvironment]);
      if (!job) return null;
      await execute(db,`UPDATE merchant_payment_jobs SET status='running',attempts=attempts+1,lease=?,
        lease_until=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 5 MINUTE) WHERE id=?`,[lease,job.id]);
      return job;
    });
    if (!jobs) return false;
    const job=jobs;
    try {
      await run(async db=>{
        const m=await orgMerchant(db,job.org_id,job.merchant_id,true);
        const owned=await first(db,'SELECT id FROM merchant_payment_jobs WHERE id=? AND lease=? AND status=\'running\' FOR UPDATE',[job.id,lease]);
        if (!m||!owned) return;
        // Provider mutation keys are reused only inside Stripe's documented retention window.
        if (['onboard','checkout','refund'].includes(job.kind)&&job.age_seconds>=43200) {
          throw permanent('Mutation retry window elapsed. Verify the provider record before any new attempt.');
        }
        await runJob(db,m,job);
        await execute(db,`UPDATE merchant_payment_jobs SET status='done',lease=NULL,lease_until=NULL,last_error=NULL WHERE id=? AND lease=?`,[job.id,lease]);
      });
    } catch (error) {
      const last=error.permanent||Number(job.attempts)>=7;
      const safeMessage=error.permanent&&/^[A-Za-z .']{1,185}$/.test(error.message)?error.message:
        Number.isInteger(error.status)?'Provider HTTP '+error.status:'Payment operation could not be completed';
      const delay=Math.min(3600,30*2**Number(job.attempts));
      await run(async db=>{
        const m=await orgMerchant(db,job.org_id,job.merchant_id,true);
        const update=await execute(db,`UPDATE merchant_payment_jobs SET status=?,lease=NULL,lease_until=NULL,last_error=?,
          next_attempt_at=TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP()) WHERE id=? AND lease=?`,
        [last?'exception':'pending',safeMessage,delay,job.id,lease]);
        if (last&&update.affectedRows&&m) {
          if (job.kind==='checkout') await execute(db,`UPDATE merchant_payment_transactions SET status='exception',last_exception=?
            WHERE id=? AND org_id=? AND environment=? AND status='reserved'`,[safeMessage,job.target_id,m.org_id,m.environment]);
          await audit(db,m,'job:'+job.id+':exception','job',String(job.id),'job_exception',{kind:job.kind,target:job.target_id,reason:safeMessage});
        }
      });
    }
    return true;
  }
  return {merchant,adapter,onboard,onboardingUrl,syncMerchant,machinePoint,serviceInvoice,publicMachineCheckout,publicInvoiceCheckout,
    point:code=>getPoint(undefined,code),publicOrder,requestRefund,acceptWebhook,tick};
}
