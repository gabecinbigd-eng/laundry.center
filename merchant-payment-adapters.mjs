import { parseStripeEvent } from './billing.mjs';

export const paymentOperations = Object.freeze([
  'merchantOnboarding','merchantStatus','customerCreation','tokenization','hostedCheckout','embeddedCheckout','authorization',
  'capture','refund','void','recurringBilling','ach','paymentStatus','transactionHistory','webhooks','settlements','settlementEntries','refundHistory',
  'chargebacks','terminalRegistration','terminalTransactions'
]);

export const providerId=(value,prefix)=>typeof value==='string'&&value.length<=100&&new RegExp('^'+prefix+'_[a-zA-Z0-9_]+$').test(value);
const sandboxKey=key=>typeof key==='string'&&/^(?:sk|rk)_test_[A-Za-z0-9]+$/.test(key);

export function paymentAdapter(name,environment,handlers) {
  const capabilities=Object.freeze(Object.fromEntries(paymentOperations.map(operation=>[operation,typeof handlers[operation]==='function'])));
  return Object.freeze({name,environment,capabilities,run(operation,...args) {
    if (!Object.hasOwn(capabilities,operation)||!capabilities[operation]) throw new Error('Unsupported payment operation');
    return handlers[operation](...args);
  }});
}
export const merchantStripeConfig=()=>({
  key:process.env.MERCHANT_STRIPE_TEST_SECRET_KEY, webhook:process.env.MERCHANT_STRIPE_TEST_WEBHOOK_SECRET
});

export const merchantStripeReady=cfg=>sandboxKey(cfg?.key)&&/^whsec_[A-Za-z0-9]+$/.test(cfg?.webhook??'');
const invalid=()=>Object.assign(new Error('Provider data failed validation'),{permanent:true});
export function externalUrl(value,host) {
  try {
    const url=new URL(value);
    return url.protocol==='https:'&&url.hostname===host&&!url.username&&!url.password&&!url.port&&url.href.length<=700?url.href:null;
  } catch {return null;}
}
const internalId=value=>typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
export const validInternalId=internalId;
const providerObjectId=(id,prefix)=>{
  if (!providerId(id,prefix)) throw invalid();
  return id;
};
const trackedEvents=new Map([
  ['account.updated','acct'],['checkout.session.completed','cs'],['checkout.session.expired','cs'],
  ['payment_intent.succeeded','pi'],['payment_intent.payment_failed','pi'],['payment_intent.canceled','pi'],
  ['charge.refunded','ch'],['refund.created','re'],['refund.updated','re'],['refund.failed','re'],
  ['charge.dispute.created','du'],['charge.dispute.updated','du'],['charge.dispute.closed','du'],
  ['payout.reconciliation_completed','po'],['payout.created','po'],['payout.updated','po'],['payout.paid','po'],['payout.failed','po'],['payout.canceled','po']
]);

export function stripeMerchantSandbox(cfg=merchantStripeConfig(),transport=fetch) {
  if (!merchantStripeReady(cfg)) return null;
  const call=async(path,options={})=>{
    const {account,fields,key,params}=options;
    if (Object.hasOwn(options,'account')) providerObjectId(account,'acct');
    const url=new URL('https://api.stripe.com/v1/'+path);
    if (params) url.search=new URLSearchParams(params).toString();
    const response=await transport(url,{
      method:fields?'POST':'GET',redirect:'error',
      headers:{Authorization:'Bearer '+cfg.key,'Stripe-Version':'2025-06-30.basil',
        ...(account?{'Stripe-Account':account}:{}),...(key?{'Idempotency-Key':key}:{})},
      body:fields&&new URLSearchParams(Object.entries(fields).map(([name,value])=>[name,String(value)])),
      signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) throw Object.assign(new Error('Provider HTTP '+response.status),
      {permanent:response.status>=400&&response.status<500&&![409,425,429].includes(response.status),status:response.status});
    const object=await response.json();
    if (object.livemode===true) throw invalid();
    return object;
  };
  const list=async(path,account,params={})=>{
    const rows=[];
    let cursor;
    for (let page=0;page<10;page++) {
      const response=await call(path,{account,params:{...params,limit:'100',...(cursor?{starting_after:cursor}:{})}});
      if (!Array.isArray(response.data)||response.data.some(row=>row.livemode===true)) throw invalid();
      rows.push(...response.data);
      if (!response.has_more) return rows;
      cursor=response.data.at(-1)?.id;
      if (!cursor) throw invalid();
    }
    throw Object.assign(new Error('Provider report requires a narrower time window'),{permanent:true});
  };
  return paymentAdapter('stripe_connect','sandbox',{
    merchantOnboarding:async({account,merchant,origin,key})=>{
      if (!internalId(merchant)) throw invalid();
      if (!account) {
        const created=await call('accounts',{key,fields:{type:'standard',country:'US','metadata[laundrocat_merchant]':merchant}});
        return {account:providerObjectId(created.id,'acct')};
      }
      const redirect='/workspace/merchant-payments';
      const result=await call('account_links',{fields:{account,type:'account_onboarding',
        return_url:origin+redirect,refresh_url:origin+redirect}});
      const url=externalUrl(result.url,'connect.stripe.com');
      if (!url) throw invalid();
      return {url};
    },
    merchantStatus:async({account})=>{
      const result=await call('accounts/'+providerObjectId(account,'acct'));
      if (result.id!==account || result.country!=='US' || result.controller?.stripe_dashboard?.type!=='full'
        || result.controller?.losses?.payments!=='stripe' || result.controller?.fees?.payer!=='account') throw invalid();
      return {ready:result.charges_enabled===true&&result.payouts_enabled===true,submitted:result.details_submitted===true};
    },
    customerCreation:async({account,customer,name,email,key})=>{
      if (!internalId(customer)) throw invalid();
      const result=await call('customers',{account,key,fields:{name,...(email?{email}:{}),'metadata[laundrocat_customer]':customer}});
      return providerObjectId(result.id,'cus');
    },
    hostedCheckout:async({account,payment,amount,currency,label,returnUrl,key})=>{
      if (!internalId(payment)||!Number.isSafeInteger(amount)||amount<50||currency!=='USD') throw invalid();
      const result=await call('checkout/sessions',{account,key,fields:{mode:'payment',ui_mode:'hosted',
        success_url:returnUrl,cancel_url:returnUrl,'payment_method_types[0]':'card',client_reference_id:payment,
        'line_items[0][price_data][currency]':'usd','line_items[0][price_data][unit_amount]':amount,
        'line_items[0][price_data][product_data][name]':label,'line_items[0][quantity]':1,
        'payment_intent_data[metadata][laundrocat_payment]':payment}});
      const url=externalUrl(result.url,'checkout.stripe.com');
      if (!url||result.livemode!==false||result.client_reference_id!==payment||result.amount_total!==amount||result.currency!=='usd') throw invalid();
      return {id:providerObjectId(result.id,'cs'),url};
    },
    refund:async({account,intent,refund,amount,key})=>{
      if (!internalId(refund)||!Number.isSafeInteger(amount)||amount<=0) throw invalid();
      const result=await call('refunds',{account,key,fields:{payment_intent:providerObjectId(intent,'pi'),amount,'metadata[laundrocat_refund]':refund}});
      if (result.amount!==amount||result.payment_intent!==intent||result.currency!=='usd') throw invalid();
      return {id:providerObjectId(result.id,'re'),status:result.status};
    },
    paymentStatus:async({account,session,intent,object,type})=>{
      if (type==='charge'||type==='refund'||type==='dispute') {
        const [path,prefix]=type==='charge'?['charges','ch']:type==='refund'?['refunds','re']:['disputes','du'];
        return call(path+'/'+providerObjectId(object,prefix),{account});
      }
      if (session) return call('checkout/sessions/'+providerObjectId(session,'cs'),{account});
      return call('payment_intents/'+providerObjectId(intent,'pi'),{account,params:{'expand[]':'latest_charge.balance_transaction'}});
    },
    transactionHistory:({account,since})=>list('payment_intents',account,since?{'created[gte]':String(since)}:{}),
    refundHistory:({account,intent})=>list('refunds',account,{payment_intent:providerObjectId(intent,'pi')}),
    settlements:({account,id})=>id?call('payouts/'+providerObjectId(id,'po'),{account}):
      list('payouts',account,{'created[gte]':String(Math.floor(Date.now()/1000)-30*86400)}),
    settlementEntries:({account,payout})=>list('balance_transactions',account,{payout:providerObjectId(payout,'po')}),
    chargebacks:({account,intent})=>list('disputes',account,{payment_intent:providerObjectId(intent,'pi')}),
    webhooks:(body,signature)=>{
      const event=parseStripeEvent(body,signature,cfg.webhook);
      if (!event||event.livemode!==false||!providerId(event.account,'acct')) return null;
      const prefix=trackedEvents.get(event.type);
      if (!prefix) return {ignored:true};
      const object=event.data.object.id;
      if (!providerId(object,prefix)||prefix==='acct'&&object!==event.account) return null;
      return {id:event.id,type:event.type,account:event.account,object};
    }
  });
}

export const merchantProvider=(name,environment)=>name==='stripe_connect'&&environment==='sandbox'?stripeMerchantSandbox():null;
