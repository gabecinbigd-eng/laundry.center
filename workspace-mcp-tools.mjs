import { digest, withinLimit } from './auth.mjs';
import { query } from './db.mjs';
import { scopedSql, locationAllowed, workspaceWide } from './location-access.mjs';
import { chicagoDay, feeKinds } from './payment-research.mjs';
import { parseLead, publicBenchmarks, savePaymentSavingsLead } from './payment-savings-routes.mjs';
import { activities, cards, assumptions, tierFees, currentAndProposal, readScenario, benchmark } from './public/payment-savings-model.mjs';
import { marketListing, publicOrderState, requestByCode, acceptMarketQuote, changeMarketOrder } from './laundry-market.mjs';
import { pricingFor, quantity, fulfillmentModes, hasLeg } from './location-services.mjs';
import { merchantPaymentStore, paymentEnvironment } from './merchant-payments.mjs';
import { accountingCsv, csvOptions } from './accounting-csv.mjs';
import { createAccountingStore } from './accounting-store.mjs';
import { mcpToolError, mayRequestMerchantQuote, mayCreateMerchantCheckout } from './workspace-mcp-access.mjs';

const text=(maxLength,minLength=1)=>({type:'string',minLength,maxLength});
const integer=(maximum=2147483647,minimum=1)=>({type:'integer',minimum,maximum});
const digit=integer(99999999,50);
const date={type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}$'};
const datetime={type:'string',pattern:'^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$'};
const uuid={type:'string',pattern:'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$'};
const yes={type:'boolean',const:true};
const object=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const scope=(...values)=>access=>values.includes(access?.workspace?.scope);
const customer=(...values)=>access=>values.includes(access?.customer?.resource_kind);
const research=scope('research','operations','finance');
const finance=scope('finance');
const operations=scope('operations');
const organizationFinance=access=>finance(access)&&workspaceWide(access.workspace);
const publicPricing=access=>research(access)||customer('quote')(access);
const authorizedCheckout=access=>customer('invoice')(access)||finance(access)&&mayCreateMerchantCheckout(access.workspace);
const booking=access=>customer('quote')(access)&&access.customer.approved_minor!=null;
const accessDenied=()=>mcpToolError('This record is unavailable to this credential.');

function tool(name,description,inputSchema,visible,handler,write=false) {
  return {visible,handler,definition:{name,description,inputSchema,annotations:{readOnlyHint:!write,destructiveHint:false,idempotentHint:name!=='schedule_laundry_pickup'}}};
}

const byMarketOrder=`SELECT o.id,o.public_code,o.request_id,p.location_id,p.org_id FROM laundry_market_orders o
  JOIN laundry_market_profiles p ON p.id=o.profile_id`;
const invoiceScope=`SELECT i.id,o.id AS order_id,o.org_id,o.location_id,o.public_code,o.customer_id,o.total_minor,o.machine_point_id
  FROM merchant_payment_invoices i JOIN merchant_payment_orders o ON o.id=i.order_id AND o.org_id=i.org_id AND o.environment=i.environment`;

async function scopedOrder(read,access,id) {
  if (access.customer) {
    const {resource_kind:kind,resource_id:resource}=access.customer;
    if (kind==='quote') {
      const rows=await read(byMarketOrder+` WHERE o.request_id=? AND (? IS NULL OR o.id=?) ORDER BY o.occurrence DESC,o.id DESC LIMIT 1`,
        [resource,id??null,id??null]);
      if (!rows.length) throw accessDenied();
      return rows[0];
    }
    if (kind!=='order'||id!=null&&String(id)!==resource) throw accessDenied();
    const [row]=await read(byMarketOrder+' WHERE o.id=?',[resource]);
    if (!row) throw accessDenied();
    return row;
  }
  const user=access.workspace;
  const loc=scopedSql(user,'p.location_id');
  const [row]=id?await read(byMarketOrder+' WHERE o.id=? AND p.org_id=?'+loc.sql,[id,user.org_id,...loc.values]):[];
  if (!row||!locationAllowed(user,row.location_id)) throw accessDenied();
  return row;
}

async function scopedInvoice(read,access,id) {
  if (access.customer) {
    // Customer credentials bind to the internal merchant order behind one private invoice URL.
    const resource=access.customer.resource_id;
    if (access.customer.resource_kind!=='invoice') throw accessDenied();
    const [row]=await read(invoiceScope+` WHERE o.id=? AND o.environment=? AND o.machine_point_id IS NULL
      AND (? IS NULL OR i.id=?)`,[resource,paymentEnvironment,id??null,id??null]);
    if (!row) throw accessDenied();
    return row;
  }
  const user=access.workspace;
  const loc=scopedSql(user,'o.location_id');
  const [row]=id?await read(invoiceScope+' WHERE i.id=? AND o.org_id=? AND o.environment=?'+loc.sql,
    [id,user.org_id,paymentEnvironment,...loc.values]):[];
  if (!row||!locationAllowed(user,row.location_id)) throw accessDenied();
  return row;
}
const quoteProperties={slug:text(120),template:integer(),units:text(15),fulfillment:{type:'string',enum:Object.keys(fulfillmentModes)}};
const confirmRateProperties={
  ...Object.fromEntries(Object.entries(assumptions).map(([key,[,,maximum]])=>[key,{type:'number',minimum:0,maximum}])),
  activity:{type:'string',enum:Object.keys(activities)},basis:{type:'string',enum:['ticket','count']},
  quoteType:{type:'string',enum:['estimate','quote']},manual:{type:'boolean'},economics:{type:'boolean'},
  mix:{type:'array',maxItems:12,minItems:1,items:object({card:{type:'string',enum:Object.keys(cards)},
    share:{type:'number',minimum:0,maximum:100},ticket:{type:'number',exclusiveMinimum:0,maximum:100000},
    ...Object.fromEntries(Object.keys(tierFees).map(key=>[key,{type:'number',minimum:0,maximum:100}]))
  },['card','share','ticket'])}
};
const onlyNonPrivateQuote=price=>price?{currency:'USD',serviceMinor:price.service,deliveryMinor:price.delivery,
  taxMinor:price.tax,totalMinor:price.total}:null;
async function listingCost(listing,args) {
  const p=await listing(args.slug);
  const t=p?.templates.find(t=>Number(t.id)===args.template);
  const units=t&&quantity(args.units,t.kind);
  if (!t||!units) throw mcpToolError('Choose a listed service and valid pounds or item count.');
  return {p,t,units};
}
const modeCharges=(template,units,mode)=> {
  const p=pricingFor(template,units,mode);
  return {currency:'USD',serviceMinor:p.total-p.transport,deliveryMinor:p.transport,estimatedBeforeTaxMinor:p.total};
};
const invoiceBalance=(invoice,payments)=>{
  const captured=payments.reduce((n,p)=>n+Number(p.captured_minor),0),refunded=payments.reduce((n,p)=>n+Number(p.refunded_minor),0);
  return {invoiceId:invoice.id,totalMinor:Number(invoice.total_minor),confirmedGrossMinor:captured,refundedMinor:refunded,
    outstandingMinor:Math.max(0,Number(invoice.total_minor)-captured),currency:'USD',environment:paymentEnvironment};
};
const paidFields=payments=>payments.map(p=>({paymentId:p.id,status:p.status,amountMinor:Number(p.amount_minor),
  capturedMinor:Number(p.captured_minor),refundedMinor:Number(p.refunded_minor)}));
async function throttle(limit,key,limitCount=12) {
  if (!await limit('mcp:'+key,limitCount,900)) throw mcpToolError('The tool request limit was reached. Try again later.');
}

export function workspaceMcpTools({read=query,limit=withinLimit,listing=marketListing,readRates=publicBenchmarks,
  readQuote=requestByCode,readTracking=publicOrderState,accept=acceptMarketQuote,changeOrder=changeMarketOrder,
  saveLead=savePaymentSavingsLead,makeMerchant=origin=>merchantPaymentStore({origin}),csv=accountingCsv,
  accounting=createAccountingStore()}={}) {
  return [
    tool('compare_payment_processors','Compare sourced US public rate records by business activity. Private offers and unpublished rates are excluded.',
      object({activity:confirmRateProperties.activity}),research,async(args)=>{
        const plans=await readRates();
        const matching=args.activity?plans.filter(p=>p.channel===activities[args.activity][1]):plans;
        return {asOf:chicagoDay(),currency:'USD',pricing:'Published references; amounts and effective dates depend on scope.',
          plans:matching.map(p=>({...p,fees:p.fees.map(fee=>({...fee,unit:feeKinds[fee.kind]?.[1]??null}))}))};
      }),
    tool('calculate_processing_savings','Model processing costs and potential savings. Incomplete published schedules cannot yield a verified savings amount.',
      object(confirmRateProperties,['activity','basis','sales','locations','machines','currentPercent','currentFixed']),research,async args=>{
        if (args.manual&&(args.proposedPercent===undefined||args.proposedFixed===undefined)) throw mcpToolError('Provide both proposed fee components.');
        if (args.economics&&(args.retained===undefined||args.servicing===undefined)) throw mcpToolError('Provide the retained share and servicing cost.');
        const missing=Object.keys(assumptions).filter(key=>args[key]===undefined&&!['ticket','count'].includes(key));
        const raw={...Object.fromEntries(missing.map(key=>[key,0])),...args,distributed:Boolean(args.mix)};
        const scenario=readScenario(raw);
        if (!scenario) throw mcpToolError('Check sales, ticket or transaction count, and any card mix.');
        const comparison=(await readRates()).map(p=>benchmark(scenario,p)).filter(Boolean);
        return {estimate:true,currency:'USD',quotedRates:args.manual?(args.quoteType??'estimate'):null,
          zeroAssumptions:missing,transactionCount:scenario.count,averageTicket:scenario.ticket,
          ...currentAndProposal(scenario),publishedBenchmarks:comparison,warning:'Estimates depend on supplied fees and current provider eligibility.'};
      }),
    tool('request_merchant_quote','Submit a verified merchant contact’s processing proposal inquiry after explicit consent. This does not open an account.',
      object({activity:confirmRateProperties.activity,machines:integer(100000,0),locations:integer(10000),monthly_sales:text(15),
        current_processor:text(150),phone:text(40),consent:yes,request_key:text(100,16)},
      ['activity','machines','locations','monthly_sales','current_processor','consent','request_key']),
      access=>research(access)&&mayRequestMerchantQuote(access.workspace),async(args,access)=>{
        const user=access.workspace;
        await throttle(limit,'merchant-quote:'+user.org_id);
        const key=digest('mcp-lead:'+user.org_id+':'+user.id+':'+args.request_key);
        const data=parseLead({name:user.display_name,business:user.business,email:user.email,phone:args.phone,activity:args.activity,
          machines:String(args.machines),locations:String(args.locations),sales:args.monthly_sales,processor:args.current_processor,
          consent:args.consent?'yes':'',submission:key});
        if (!data) throw mcpToolError('Check the business contact details and monthly card sales.');
        await saveLead(data);
        return {status:'requested',reference:key.slice(0,16),notice:'Saved for review. A processing proposal has not been issued.'};
      },true),
    tool('get_laundry_quote','Read the assigned formal quote or estimate the published pricing for a selected provider. Estimates do not reserve capacity.',
      object(quoteProperties),publicPricing,async(args,access)=>{
        if (access.customer) {
          if (Object.keys(args).length) throw accessDenied();
          const [ref]=await read('SELECT access_code FROM laundry_market_requests WHERE id=?',[access.customer.resource_id]);
          const r=ref&&await readQuote(ref.access_code);
          if (!r) throw accessDenied();
          return {quoteId:r.id,status:r.status,price:onlyNonPrivateQuote(r.pricing),terms:r.terms??null,
            expiresOn:r.expires_on??null,bookingAuthorized:booking(access),recurring:Boolean(r.contract_id)};
        }
        if (!args.slug||!args.template||!args.units||!args.fulfillment) throw mcpToolError('Provide the listing, template, quantity and fulfillment mode.');
        const {p,t,units}=await listingCost(listing,args);
        return {provider:p.name,service:t.name,minimumMinor:Number(t.minimum_minor),...modeCharges(t,units,args.fulfillment),
          estimate:true,terms:'Taxes, capacity and final service scope require a provider quote.'};
      }),
    tool('create_laundry_order','Accept the exact one-time quote explicitly authorized from its customer page. This books service without charging payment.',
      object({confirm:yes},['confirm']),booking,async(args,access,origin)=>{
        const grant=access.customer;
        await throttle(limit,'booking:'+grant.resource_id);
        const [ref]=await read('SELECT access_code FROM laundry_market_requests WHERE id=?',[grant.resource_id]);
        if (!ref||!args.confirm) throw accessDenied();
        await accept(ref.access_code,null,undefined,{id:grant.resource_id,amount:Number(grant.approved_minor)});
        const row=await scopedOrder(read,access);
        return {status:'booked',orderId:row.id,trackingUrl:origin+'/laundry-tracking/'+row.public_code,payment:'No charge initiated'};
      },true),
    tool('get_customer_balance','Read a scoped invoice balance, or sum one customer’s invoices visible to a merchant finance credential.',
      object({invoice_id:uuid,customer_id:uuid}),access=>finance(access)||customer('invoice')(access),async(args,access,origin)=>{
        if (args.customer_id) {
          if (!finance(access)||args.invoice_id) throw accessDenied();
          const user=access.workspace;
          const location=scopedSql(user,'o.location_id');
          const rows=await read(invoiceScope+' WHERE o.org_id=? AND o.customer_id=? AND o.environment=?'+location.sql+' ORDER BY i.id LIMIT 101',
            [user.org_id,args.customer_id,paymentEnvironment,...location.values]);
          if (!rows.length) throw accessDenied();
          if (rows.length>100) throw mcpToolError('Use a single invoice ID for a customer with more than 100 visible invoices.');
          const merchant=makeMerchant(origin);
          const books=await Promise.all(rows.map(async row=>{
            const state=await merchant.publicOrder(row.public_code);
            if (!state) throw accessDenied();
            return invoiceBalance(row,state.payments);
          }));
          return {customerId:args.customer_id,currency:'USD',environment:paymentEnvironment,invoices:books,
            outstandingMinor:books.reduce((n,row)=>n+row.outstandingMinor,0)};
        }
        const invoice=await scopedInvoice(read,access,args.invoice_id);
        const state=await makeMerchant(origin).publicOrder(invoice.public_code);
        if (!state) throw accessDenied();
        return {...invoiceBalance(invoice,state.payments),availableToPayMinor:state.remaining};
      }),
    tool('create_payment_link','Reserve an authorized sandbox merchant invoice payment and return its private checkout page. Opening this link never charges a card.',
      object({invoice_id:uuid,amount_minor:digit,authorize_checkout:yes,request_key:text(100,16)},['amount_minor','authorize_checkout','request_key']),
      authorizedCheckout,async(args,access,origin)=>{
        const invoice=await scopedInvoice(read,access,args.invoice_id);
        if (!args.authorize_checkout||invoice.machine_point_id) throw accessDenied();
        await throttle(limit,'payment-link:'+invoice.id);
        const merchant=makeMerchant(origin);
        const submission=digest('mcp-payment:'+invoice.id+':'+args.request_key);
        const result=await merchant.publicInvoiceCheckout(invoice.public_code,submission,args.amount_minor);
        if (!result) throw mcpToolError('Sandbox hosted checkout is unavailable for this invoice.');
        return {checkoutUrl:origin+'/pay/invoice/'+invoice.public_code+'?payment='+result.payment.id,paymentId:result.payment.id,
          status:result.payment.status,environment:paymentEnvironment,amountMinor:args.amount_minor,notice:'Pay only on the hosted provider checkout. No charge was initiated.'};
      },true),
    tool('get_payment_status','Read payment status for a scoped invoice. Completion reflects recorded provider confirmation, not the creation of a link.',
      object({invoice_id:uuid,payment_id:uuid}),access=>finance(access)||customer('invoice')(access),async(args,access,origin)=>{
        let key=args.invoice_id;
        if (!key&&args.payment_id&&finance(access)) {
          const user=access.workspace,location=scopedSql(user,'o.location_id');
          const [linked]=await read(invoiceScope+` JOIN merchant_payment_transactions t
            ON t.order_id=o.id AND t.org_id=o.org_id AND t.environment=o.environment
            WHERE t.id=? AND o.org_id=? AND o.environment=?`+location.sql,[args.payment_id,user.org_id,paymentEnvironment,...location.values]);
          if (!linked) throw accessDenied();
          key=linked.id;
        }
        const invoice=await scopedInvoice(read,access,key);
        const state=await makeMerchant(origin).publicOrder(invoice.public_code);
        if (!state) throw accessDenied();
        const rows=paidFields(state.payments);
        const payments=args.payment_id?rows.filter(row=>row.paymentId===args.payment_id):rows;
        if (args.payment_id&&!payments.length) throw accessDenied();
        return {...invoiceBalance(invoice,state.payments),payments};
      }),
    tool('schedule_laundry_pickup','Arrange an authorized merchant pickup on a known order. Records internal or independently booked dispatch; no carrier API call is made.',
      object({order_id:integer(),provider:{type:'string',enum:['internal','independent','external_manual']},driver_id:integer(),
        courier:text(150),insurance:text(180),insurance_until:date,reference:text(110),start:datetime,end:datetime,
        expense:text(15),authorize_schedule:yes},['order_id','provider','start','end','expense','authorize_schedule']),
      operations,async(args,access)=>{
        if (!args.authorize_schedule) throw accessDenied();
        const row=await scopedOrder(read,access,args.order_id);
        await throttle(limit,'pickup:'+access.workspace.org_id);
        await changeOrder(access.workspace,row.location_id,row.id,{...args,action:'schedule',leg:'pickup',
          driver:args.driver_id?String(args.driver_id):undefined});
        return {status:'scheduled',orderId:row.id,pickupWindowUtc:[args.start,args.end],dispatch:args.provider};
      },true),
    tool('get_delivery_quote','Compare a published laundry listing’s pickup, delivery and store handoff fees. Unconfirmed third-party costs are shown as unavailable.',
      object({slug:quoteProperties.slug,template:quoteProperties.template,units:quoteProperties.units},['slug','template','units']),
      research,async(args)=>{
        const {p,t,units}=await listingCost(listing,args);
        return {provider:p.name,estimate:true,options:Object.keys(fulfillmentModes).map(mode=>({mode,
          includesPickup:hasLeg(mode,'pickup'),includesDelivery:hasLeg(mode,'delivery'),...modeCharges(t,units,mode)})),
          carrierQuotes:'Unavailable in this workspace. No carrier dispatch or external request was made.'};
      }),
    tool('track_laundry_order','Track processing and delivery on an authorized customer order or a merchant location.',
      object({order_id:integer()}),access=>operations(access)||customer('order','quote')(access),async(args,access)=>{
        const row=await scopedOrder(read,access,args.order_id);
        const status=await readTracking(row.public_code);
        if (!status) throw accessDenied();
        return {orderId:row.id,stage:status.stage,processingDate:status.occurrence,verifiedUnitsHundredths:status.verified_units,
          shipments:status.shipments.map(s=>({leg:s.leg,state:s.state,windowStartUtc:s.collection_window,windowEndUtc:s.delivery_window}))};
      }),
    tool('get_accounting_status','Review your workspace’s accounting posting mode, balances, settlement differences and failed sync entries.',
      object({}),organizationFinance,async(args,access)=>{
        const data=await accounting.dashboard(access.workspace.org_id);
        const invoices=data.docs.filter(d=>d.kind==='invoice');
        return {mode:data.w.mode,sandboxConnection:data.c?.status??'unconnected',
          outstandingMinor:invoices.reduce((sum,d)=>sum+Math.max(0,Number(d.total_minor)-Number(d.applied)),0),
          paidInvoices:invoices.filter(d=>Number(d.applied)>=Number(d.total_minor)).length,
          unappliedMinor:data.docs.filter(d=>d.kind==='payment'&&!d.invoice_id).reduce((sum,d)=>sum+Number(d.total_minor),0),
          settlementDifferences:data.reconciliations.filter(r=>r.status!=='matched').map(r=>({
            settlementId:r.settlement_id,status:r.status,bankDifferenceMinor:Number(r.bank_net_minor)-Number(r.processor_net_minor)})),
          failedSync:data.jobs.filter(j=>j.status==='exception').map(j=>({documentId:j.document_id,attempts:j.attempts,error:j.last_error})),
          currency:'USD',scope:'Recent locally staged records and sandbox reconciliation'};
      }),
    tool('export_accounting_csv','Generate a configurable CSV report for the authorized accounting workspace, with QuickBooks import candidates gated by edition and posting mode.',
      object({kind:{type:'string',enum:Object.keys(csvOptions)},from:date,to:date,delimiter:{type:'string',enum:['comma','semicolon','tab']},
        columns:text(500),headers:text(1000),confirm_quickbooks:{type:'boolean'}},['kind']),
      organizationFinance,async(args,access)=>{
        await throttle(limit,'accounting-export:'+access.workspace.id);
        const file=await csv(access.workspace.org_id,{...args,confirm:args.confirm_quickbooks?'yes':undefined});
        if (Buffer.byteLength(file.content)>256000) throw mcpToolError('Narrow the reporting period or download the full file in Workspace → Accounting.');
        return {filename:file.name,contentType:'text/csv',csv:file.content};
      })
  ];
}
