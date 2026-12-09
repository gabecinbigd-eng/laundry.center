import { randomBytes } from 'node:crypto';
import { digest, random } from './auth.mjs';
import { query, transaction } from './db.mjs';
import { validEmail } from './account-security.mjs';
import { acceptIntake, clean, hasLeg, id, pricingFor, quantity, fulfillmentModes } from './location-services.mjs';
import { dateOnly } from './fleet.mjs';
import { minorUnits } from './payment-connectors.mjs';
import { locationAllowed, memberAccess, scopedSql } from './location-access.mjs';
import { canOperateServices } from './permissions.mjs';
import { manualDelivery } from './laundry-delivery.mjs';

export const marketInput=message=>Object.assign(new Error(message),{marketInput:true,validation:true});
export const marketCode=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
export const marketSlug=value=>typeof value==='string'&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)&&value.length<=120;
export const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago'}).format(new Date());
export const segments={consumer:'Individual',hotel:'Hotel',restaurant:'Restaurant',gym:'Gym',medical:'Medical office',
  property:'Property manager',rental:'Vacation rental',laundry:'Laundry operator',other:'Other commercial customer'};
const dateAdd=(day,n)=>{
  const result=new Date(day+'T00:00:00Z');
  result.setUTCDate(result.getUTCDate()+n);
  return result.toISOString().slice(0,10);
};
const json=value=>typeof value==='string'?JSON.parse(value):value;
const run=(db,sql,params=[])=>query(sql,params,db);
const one=async(db,sql,params)=>(await run(db,sql,params))[0];
const nonnegative=(value,max=100000000)=>typeof value==='string'&&/^\d+$/.test(value)&&Number(value)<=max?Number(value):null;
const dateTime=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)&&dateOnly(value.slice(0,10))?
  value.replace('T',' ')+':00':null;
export const marketMoney=value=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(value)/100);

export function quoteEconomics({service,delivery,processing,expense,bps,tax=0}) {
  if (![service,delivery,processing,expense,bps,tax].every(n=>Number.isSafeInteger(n)&&n>=0)||bps>10000) throw marketInput('Enter valid costs and commission.');
  const commission=Math.round(service*bps/10000);
  const subtotal=service+delivery;
  const merchant=subtotal-commission;
  const contribution=merchant-processing-expense;
  return {service,delivery,processing,expense,bps,tax,commission,subtotal,merchant,contribution,
    margin:subtotal?contribution/subtotal*100:null,total:subtotal+tax};
}
export function readMarketRequest(body,kind) {
  const customer=clean(body.customer,150),email=clean(body.email,254)?.toLowerCase(),phone=clean(body.phone??'',40),
    business=clean(body.business??'',150),notes=clean(body.notes??'',1000),address=clean(body.address??'',300);
  const segment=body.segment, mode=body.fulfillment, template=id(body.template), units=quantity(body.units,kind);
  const pickup=hasLeg(mode,'pickup')?dateOnly(body.pickup_date):null,delivery=hasLeg(mode,'delivery')?dateOnly(body.delivery_date):null;
  if (body.ordinary_laundry!=='yes'||!customer||!validEmail(email)||phone===null||business===null||notes===null||address===null||
    typeof segment!=='string'||!Object.hasOwn(segments,segment)||!template||!units||
    typeof mode!=='string'||!Object.hasOwn(fulfillmentModes,mode)||!marketCode(body.submission)||
    (segment!=='consumer'&&!business)||(mode!=='dropoff'&&(!address||!phone||body.delivery_consent!=='yes'))||
    (hasLeg(mode,'pickup')&&!pickup)||(hasLeg(mode,'delivery')&&!delivery)||(pickup&&delivery&&pickup>delivery)) return null;
  return {customer,email,phone,business,notes,address:mode==='dropoff'?'':address,segment,mode,template,units,
    pickup,delivery,submission:body.submission,consent:mode!=='dropoff'};
}

const visibility=`p.published=1 AND p.insurance_verified=1 AND p.insurance_until>=?`;
const listingSQL=`SELECT p.id,p.slug,p.name,p.description,p.coverage,p.equipment,p.service_types,
  p.capacity_lb,p.available_lb,p.turnaround_hours,p.certifications,p.quality_standard,p.contracts,p.location_id,
  l.city,l.region,l.postal_code,
  (SELECT ROUND(AVG(r.score),1) FROM laundry_market_reviews r JOIN laundry_market_orders o ON o.id=r.order_id WHERE o.profile_id=p.id) rating,
  (SELECT COUNT(*) FROM laundry_market_reviews r JOIN laundry_market_orders o ON o.id=r.order_id WHERE o.profile_id=p.id) rating_count
  FROM laundry_market_profiles p JOIN locations l ON l.id=p.location_id AND l.org_id=p.org_id`;

export async function marketListings(term='',read=query) {
  const like='%'+String(term??'').slice(0,100).replaceAll('!','!!').replaceAll('%','!%').replaceAll('_','!_')+'%';
  return read(listingSQL+` WHERE ${visibility} AND (p.name LIKE ? ESCAPE '!' OR l.city LIKE ? ESCAPE '!'
    OR l.region LIKE ? ESCAPE '!' OR l.postal_code LIKE ? ESCAPE '!' OR p.service_types LIKE ? ESCAPE '!' OR p.coverage LIKE ? ESCAPE '!')
    ORDER BY l.city,p.name LIMIT 100`,[today(),like,like,like,like,like,like]);
}
export const marketSlugs=()=>query(`SELECT p.slug FROM laundry_market_profiles p WHERE ${visibility} ORDER BY p.slug`,[today()]);
export async function marketListing(slug,read=query) {
  if (!marketSlug(slug)) return null;
  const [row]=await read(listingSQL+` WHERE ${visibility} AND p.slug=?`,[today(),slug]);
  if (!row) return null;
  row.templates=await templates(row.location_id,read);
  return row;
}
export const templates=(location,read=query)=>read(`SELECT t.id,t.name,t.kind,t.unit_minor,t.minimum_minor,t.pickup_minor,t.delivery_minor
  FROM service_templates t LEFT JOIN service_cleaners c ON c.id=t.cleaner_id AND c.location_id=t.location_id
  WHERE t.location_id=? AND t.active=1 AND t.currency='USD' AND (t.kind='wash_fold' OR c.active=1) ORDER BY t.name`,[location]);

export async function submitMarketRequest(slug,body,actor,mutate=transaction) {
  return mutate(async db=>{
    const p=await one(db,`SELECT p.* FROM laundry_market_profiles p WHERE ${visibility} AND p.slug=? FOR UPDATE`,[today(),slug]);
    if (!p) throw marketInput('This provider is not accepting requests.');
    const t=await one(db,`SELECT t.kind FROM service_templates t LEFT JOIN service_cleaners c ON c.id=t.cleaner_id AND c.location_id=t.location_id
      WHERE t.id=? AND t.location_id=? AND t.active=1 AND t.currency='USD' AND (t.kind='wash_fold' OR c.active=1)`,
    [id(body.template),p.location_id]);
    const input=t&&readMarketRequest(body,t.kind);
    if (!input||input.pickup&&input.pickup<today()||input.delivery&&input.delivery<today()) throw marketInput('Check your contact, service, quantity, and requested dates.');
    if (actor?.source==='outsourcing'&&p.org_id===actor.org) throw marketInput('Choose a different laundry operator for outsourcing.');
    const key=digest(p.id+':'+(actor?.user??'public')+':'+input.submission);
    const existing=await one(db,'SELECT access_code FROM laundry_market_requests WHERE profile_id=? AND submission_key=?',[p.id,key]);
    if (existing) return existing.access_code;
    const code=random();
    await run(db,`INSERT INTO laundry_market_requests(profile_id,template_id,buyer_org_id,buyer_user_id,source,
      access_code,submission_key,customer,email,phone,business,segment,address,units,fulfillment,pickup_date,delivery_date,notes,delivery_consent)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [p.id,input.template,actor?.org??null,actor?.user??null,actor?.source??'public',code,key,input.customer,input.email,
      input.phone,input.business,input.segment,input.address,input.units,input.mode,input.pickup,input.delivery,input.notes,input.consent]);
    return code;
  });
}

const scopedProfile=(db,user,location,lock=false)=>one(db,`SELECT * FROM laundry_market_profiles WHERE org_id=? AND location_id=?`+
  (lock?' FOR UPDATE':''),[user.org_id,location]);
export async function saveMarketProfile(user,location,body) {
  const limits={name:150,description:2000,coverage:500,equipment:500,service_types:500,certifications:500,quality_standard:800,insurance_reference:180};
  const values=Object.keys(limits).map(key=>clean(body[key]??'',limits[key]));
  const capacity=nonnegative(body.capacity_lb,1000000),available=nonnegative(body.available_lb,1000000),
    turnaround=nonnegative(body.turnaround_hours,8760),until=dateOnly(body.insurance_until);
  if (!marketSlug(body.slug)||values.includes(null)||!values[0]||!values[1]||!values[2]||!values[4]||
    !values[6]||!values[7]||!capacity||available===null||available>capacity||!turnaround||!until) throw marketInput('Complete the service profile and insurance fields.');
  return transaction(async db=>{
    const prior=await scopedProfile(db,user,location,true);
    const site=await one(db,'SELECT id FROM locations WHERE org_id=? AND id=? FOR UPDATE',[user.org_id,location]);
    if (!site||!locationAllowed(user,location)) throw marketInput('Choose an authorized location.');
    const verified=Boolean(prior?.insurance_verified&&prior.insurance_reference===values[7]&&prior.insurance_until===until);
    const publish=body.published==='yes';
    if (publish&&(!verified||until<today())) throw marketInput('Publication requires a current insurance review by a platform admin.');
    const columns=Object.keys(limits);
    const args=[body.slug,...values,capacity,available,turnaround,until,verified,body.contracts==='yes',publish];
    const fields=['slug',...columns,'capacity_lb','available_lb','turnaround_hours','insurance_until','insurance_verified','contracts','published'];
    try {
      if (prior) await run(db,'UPDATE laundry_market_profiles SET '+fields.map(k=>k+'=?').join(',')+' WHERE org_id=? AND id=?',[...args,user.org_id,prior.id]);
      else await run(db,'INSERT INTO laundry_market_profiles(org_id,location_id,'+fields.join(',')+') VALUES('+
        [user.org_id,location,...args].map(()=>'?').join(',')+')',[user.org_id,location,...args]);
    } catch(error) {if (error.code==='ER_DUP_ENTRY') throw marketInput('Choose an unused listing URL.');throw error;}
  });
}
export async function checkInsurance(key,reference,until,approve,actor) {
  const result=await query(`UPDATE laundry_market_profiles SET insurance_verified=?,published=IF(?,published,0),insurance_reviewed_by=?,insurance_reviewed_at=UTC_TIMESTAMP()
    WHERE id=? AND insurance_reference=? AND insurance_until=? AND (?=0 OR insurance_until>=?)`,
  [approve,approve,actor,key,reference,until,approve,today()]);
  return Boolean(result.affectedRows);
}
const quoteSelect=`SELECT r.*,q.pricing,q.expires_on,q.terms,q.turnaround_hours,c.id AS contract_id,
 c.status AS contract_status,c.frequency_days,c.next_run,c.end_on,c.terms AS contract_terms
 FROM laundry_market_requests r LEFT JOIN laundry_market_quotes q ON q.request_id=r.id
 LEFT JOIN laundry_market_contracts c ON c.request_id=r.id`;
export async function requestByCode(code) {
  if (!marketCode(code)) return null;
  const row=await one(undefined,quoteSelect+` WHERE r.access_code=?`,[code]);
  if (!row) return null;
  row.pricing=json(row.pricing);
  row.orders=await query('SELECT public_code,occurrence,stage FROM laundry_market_orders WHERE request_id=? ORDER BY occurrence DESC LIMIT 30',[row.id]);
  return row;
}
export async function quoteMarketRequest(user,location,key,body) {
  const service=minorUnits(body.service),delivery=minorUnits(body.delivery),processing=minorUnits(body.processing),
    expense=minorUnits(body.expense),tax=minorUnits(body.tax),bps=minorUnits(body.commission),terms=clean(body.terms,800),
    turnaround=nonnegative(body.turnaround_hours,8760),expiry=dateOnly(body.expires_on);
  if (!terms||!turnaround||!expiry||expiry<today()||![service,delivery,processing,expense,bps,tax].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000)||!service) {
    throw marketInput('Enter a pricing breakdown, turnaround, terms and an expiration date.');
  }
  const price=quoteEconomics({service,delivery,processing,expense,bps,tax});
  if (price.total>99999999) throw marketInput('Quote exceeds the supported invoice amount.');
  const cadence=body.frequency_days?nonnegative(body.frequency_days,365):0;
  const next=dateOnly(body.next_run),end=dateOnly(body.end_on),contract=clean(body.contract_terms??'',800);
  if (cadence===null||cadence&&(cadence<7||!next||!end||next<=today()||end<next||!contract)) throw marketInput('Check the contract schedule and terms.');
  return transaction(async db=>{
    const p=await scopedProfile(db,user,location,true);
    const r=p&&await one(db,'SELECT * FROM laundry_market_requests WHERE id=? AND profile_id=? FOR UPDATE',[key,p.id]);
    if (!r||r.status!=='requested'||cadence&&(!p.contracts||r.segment==='consumer')) throw marketInput('This request is unavailable for quoting.');
    await run(db,'INSERT INTO laundry_market_quotes(request_id,pricing,expires_on,turnaround_hours,terms,created_by) VALUES(?,?,?,?,?,?)',
      [key,JSON.stringify(price),expiry,turnaround,terms,user.id]);
    if (cadence) await run(db,`INSERT INTO laundry_market_contracts(request_id,frequency_days,next_run,end_on,terms) VALUES(?,?,?,?,?)`,
      [key,cadence,next,end,contract]);
    await run(db,"UPDATE laundry_market_requests SET status='quoted' WHERE id=?",[key]);
  });
}
export async function declineRequest(user,location,key) {
  const result=await query(`UPDATE laundry_market_requests r JOIN laundry_market_profiles p ON p.id=r.profile_id
    SET r.status='declined' WHERE r.id=? AND p.org_id=? AND p.location_id=? AND r.status IN ('requested','quoted')`,[key,user.org_id,location]);
  return Boolean(result.affectedRows);
}
async function event(db,order,actor,action,note='',bag=null,shipment=null) {
  await run(db,`INSERT INTO laundry_market_events(order_id,actor_id,action,note,bag_id,shipment_id) VALUES(?,?,?,?,?,?)`,
    [order,actor,action,note,bag,shipment]);
}
async function createOrder(db,r,p,day,actor) {
  const t=await one(db,'SELECT kind,active FROM service_templates WHERE id=? AND location_id=?',[r.template_id,p.location_id]);
  if (!t?.active||p.insurance_until<today()||!p.insurance_verified||!p.published) throw marketInput('This location cannot accept an order right now.');
  const price=json(r.pricing);
  const workout=t.kind==='wash_fold'?Math.ceil(r.units/100):0;
  if (workout) {
    const [scheduled]=await run(db,`SELECT COALESCE(SUM(CEILING(COALESCE(o.verified_units,r.units)/100)),0) AS units FROM laundry_market_orders o
      JOIN laundry_market_requests r ON r.id=o.request_id JOIN service_templates t ON t.id=r.template_id
      WHERE o.profile_id=? AND o.occurrence=? AND t.kind='wash_fold'`,[p.id,day]);
    if (Number(scheduled.units)+workout>p.available_lb) throw marketInput('This date exceeds the location’s available processing capacity.');
  }
  const [site]=await run(db,'SELECT services_code FROM locations WHERE id=? AND org_id=?',[p.location_id,p.org_id]);
  const sourceDay=r.pickup_date??r.delivery_date??day;
  const shift=date=>date?dateAdd(day,Math.max(0,Math.round((Date.parse(date)-Date.parse(sourceDay))/86400000))):null;
  const order=await acceptIntake({id:p.location_id,org_id:p.org_id,services_code:site.services_code},{
    customer:r.customer,email:r.email,phone:r.phone,notes:r.notes,address:r.address,mode:r.fulfillment,
    template:r.template_id,submission:digest('market-order:'+r.id+':'+day),pickup:shift(r.pickup_date),
    delivery:shift(r.delivery_date),itemCount:t.kind==='dry_cleaning'?r.units/100:null
  },actor,fn=>fn(db));
  await run(db,`UPDATE service_orders SET status='accepted',total_minor=?,units_hundredths=?,commission_minor=0,marketplace_managed=1 WHERE id=? AND location_id=?`,
    [price.total,r.units,order.id,p.location_id]);
  const code=random();
  const created=await run(db,`INSERT INTO laundry_market_orders(profile_id,request_id,service_order_id,occurrence,public_code) VALUES(?,?,?,?,?)`,
    [p.id,r.id,order.id,day,code]);
  await event(db,created.insertId,actor,'booked');
  return code;
}
export async function acceptMarketQuote(code,contractConsent,mutate=transaction,authorization) {
  if (!marketCode(code)) throw marketInput('Unknown request.');
  return mutate(async db=>{
    const ref=await one(db,'SELECT profile_id FROM laundry_market_requests WHERE access_code=?',[code]);
    const p=ref&&await one(db,'SELECT * FROM laundry_market_profiles WHERE id=? FOR UPDATE',[ref.profile_id]);
    const r=p&&await one(db,quoteSelect+' WHERE r.profile_id=? AND r.access_code=? FOR UPDATE',[p.id,code]);
    if (!r||!r.pricing) throw marketInput('This quote is unavailable.');
    if (authorization&&(String(r.id)!==authorization.id||r.contract_id||json(r.pricing).total!==authorization.amount)) {
      throw marketInput('The quote no longer matches the authorized one-time booking.');
    }
    if (r.status==='accepted') return;
    const day=r.pickup_date??r.delivery_date??today();
    if (r.status!=='quoted'||r.expires_on<today()||day<today()) throw marketInput('This quote expired or the requested dates passed.');
    if (r.contract_id&&contractConsent!=='yes') throw marketInput('Accept the recurring contract terms before booking.');
    await createOrder(db,r,p,day,null);
    await run(db,"UPDATE laundry_market_requests SET status='accepted' WHERE id=?",[r.id]);
    if (r.contract_id) await run(db,"UPDATE laundry_market_contracts SET status='active',consent_at=UTC_TIMESTAMP() WHERE id=?",[r.contract_id]);
  });
}
export async function contractAction(user,location,key,action,expected) {
  return transaction(async db=>{
    const p=await scopedProfile(db,user,location,true);
    const r=p&&await one(db,quoteSelect+' WHERE c.id=? AND r.profile_id=? FOR UPDATE',[key,p.id]);
    if (!r||r.contract_status!=='active') throw marketInput('This contract is not active at this location.');
    if (action==='end') {
      await run(db,"UPDATE laundry_market_contracts SET status='ended' WHERE id=?",[key]);
      return;
    }
    if (action!=='generate'||r.next_run!==expected||r.next_run<today()||r.next_run>r.end_on||r.next_run>dateAdd(today(),14)) {
      throw marketInput('Generate the next occurrence within its contract window and up to 14 days ahead.');
    }
    await createOrder(db,r,p,r.next_run,user.id);
    const next=dateAdd(r.next_run,r.frequency_days);
    await run(db,'UPDATE laundry_market_contracts SET next_run=?,status=? WHERE id=?',[next,next>r.end_on?'ended':'active',key]);
  });
}

const bagTransitions={collected:['tagged'],received:['tagged','collected'],processing:['received'],packed:['processing'],
  outbound:['packed'],delivered:['packed','outbound']};
export function bagTransition(state,to,{pickup,delivery,stage}) {
  if (!Object.hasOwn(bagTransitions,to)||!bagTransitions[to].includes(state)) return false;
  if (to==='collected') return pickup&&stage==='booked';
  if (to==='received') return stage==='booked'&&(!pickup||state==='collected');
  if (to==='processing') return stage==='processing';
  if (to==='packed') return stage==='inspection';
  if (to==='outbound') return delivery&&stage==='packaged';
  return stage==='packaged'&&(!delivery||state==='outbound');
}
const ordersSQL=`SELECT o.*,r.fulfillment,r.address,r.customer,r.email,r.phone,r.units,r.delivery_consent,r.pickup_date,r.delivery_date,
  t.kind,q.pricing,s.requested_pickup,s.requested_delivery,p.org_id,p.location_id,p.name,p.quality_standard
  FROM laundry_market_orders o JOIN laundry_market_profiles p ON p.id=o.profile_id
  JOIN laundry_market_requests r ON r.id=o.request_id JOIN service_templates t ON t.id=r.template_id
  JOIN laundry_market_quotes q ON q.request_id=r.id JOIN service_orders s ON s.id=o.service_order_id AND s.location_id=p.location_id`;
const marketOrder=(db,user,location,key,lock=false)=>one(db,ordersSQL+` WHERE p.org_id=? AND p.location_id=? AND o.id=?`+
  (lock?' FOR UPDATE':''),[user.org_id,location,key]);

export async function marketDesk(user,location) {
  const p=await scopedProfile(undefined,user,location);
  if (!p) return {profile:null,requests:[],outgoing:[],orders:[]};
  const [requests,outgoing,orders]=await Promise.all([
    query(quoteSelect+' WHERE r.profile_id=? ORDER BY r.id DESC LIMIT 100',[p.id]),
    query(`SELECT r.access_code,r.status,r.business,p.name AS provider FROM laundry_market_requests r
      JOIN laundry_market_profiles p ON p.id=r.profile_id WHERE r.buyer_org_id=? AND r.buyer_user_id=?
      ORDER BY r.id DESC LIMIT 100`,[user.org_id,user.id]),
    query(ordersSQL+' WHERE o.profile_id=? ORDER BY o.id DESC LIMIT 100',[p.id])
  ]);
  return {profile:p,requests,outgoing,orders};
}
export async function buyerRequests(user) {
  return query(`SELECT r.access_code,r.status,r.business,p.name AS provider FROM laundry_market_requests r
    JOIN laundry_market_profiles p ON p.id=r.profile_id WHERE r.buyer_org_id=? AND r.buyer_user_id=?
    ORDER BY r.id DESC LIMIT 100`,[user.org_id,user.id]);
}
export async function orderDetails(user,location,key) {
  const order=await marketOrder(undefined,user,location,key);
  if (!order) return null;
  const [bags,shipments,events,complaints]=await Promise.all([
    query('SELECT * FROM laundry_market_bags WHERE order_id=? ORDER BY id',[key]),
    query('SELECT * FROM laundry_market_shipments WHERE order_id=? ORDER BY leg',[key]),
    query(`SELECT e.*,b.code FROM laundry_market_events e LEFT JOIN laundry_market_bags b ON b.id=e.bag_id AND b.order_id=e.order_id
      WHERE e.order_id=? ORDER BY e.id DESC LIMIT 200`,[key]),
    query('SELECT * FROM laundry_market_complaints WHERE order_id=? ORDER BY id DESC LIMIT 50',[key])
  ]);
  const price=json(order.pricing);
  const recorded=shipments.filter(s=>s.state!=='canceled');
  const expected=Number(hasLeg(order.fulfillment,'pickup'))+Number(hasLeg(order.fulfillment,'delivery'));
  const scheduledExpense=recorded.reduce((n,s)=>n+Number(s.expense_minor),0);
  const expense=recorded.length===expected?scheduledExpense:Math.max(price.expense,scheduledExpense);
  return {order,bags,shipments,events,complaints,price,expense,contribution:price.merchant-price.processing-expense};
}

export async function publicOrderState(code) {
  if (!marketCode(code)) return null;
  const row=await one(undefined,`SELECT o.id,o.occurrence,o.stage,o.verified_units,p.name,t.kind FROM laundry_market_orders o
    JOIN laundry_market_profiles p ON p.id=o.profile_id JOIN laundry_market_requests r ON r.id=o.request_id
    JOIN service_templates t ON t.id=r.template_id WHERE o.public_code=?`,[code]);
  if (!row) return null;
  const states=await query('SELECT leg,state,collection_window,delivery_window FROM laundry_market_shipments WHERE order_id=?',[row.id]);
  return {...row,shipments:states};
}
export async function customerFeedback(code,body) {
  return transaction(async db=>{
    const o=marketCode(code)&&await one(db,'SELECT id,stage FROM laundry_market_orders WHERE public_code=? FOR UPDATE',[code]);
    if (!o) throw marketInput('This order is unavailable.');
    if (body.action==='rating') {
      const score=nonnegative(body.score,5);
      if (!score||!['delivered','closed'].includes(o.stage)) throw marketInput('Rate a completed order from one to five.');
      await run(db,'INSERT INTO laundry_market_reviews(order_id,score) VALUES(?,?) ON DUPLICATE KEY UPDATE score=VALUES(score)',[o.id,score]);
    } else if (body.action==='complaint') {
      const message=clean(body.details,800);
      if (!message) throw marketInput('Describe the issue without including payment or medical information.');
      const [total]=await run(db,'SELECT COUNT(*) count FROM laundry_market_complaints WHERE order_id=?',[o.id]);
      if (Number(total.count)>=10) throw marketInput('Contact the provider to add details to your existing complaint.');
      await run(db,'INSERT INTO laundry_market_complaints(order_id,details) VALUES(?,?)',[o.id,message]);
      await event(db,o.id,null,'complaint_received');
    } else throw marketInput('Choose a feedback action.');
  });
}

const advanceCore={processing:'in_progress',inspection:'in_progress',rework:'in_progress',packaged:'ready',delivered:'completed',closed:'completed'};
const good=(bags,states)=>bags.length>0&&bags.every(b=>states.includes(b.state));
async function progress(db,o,user,body,bags,shipments) {
  const action=body.action;
  const hasPickup=hasLeg(o.fulfillment,'pickup'),hasDelivery=hasLeg(o.fulfillment,'delivery');
  const completed=leg=>shipments.some(s=>s.leg===leg&&s.state==='completed');
  if (action==='verify') {
    const weight=quantity(body.units,o.kind);
    if (!weight||o.stage!=='booked'||!good(bags,['received'])) throw marketInput('Receive all bags before verifying weight or count.');
    if (o.kind==='wash_fold') {
      const capacity=await one(db,`SELECT p.available_lb,COALESCE(SUM(CEILING(COALESCE(other.verified_units,r.units)/100)),0) AS booked_lb
        FROM laundry_market_profiles p LEFT JOIN laundry_market_orders other ON other.profile_id=p.id
          AND other.occurrence=? AND other.id<>? AND EXISTS (SELECT 1 FROM laundry_market_requests request
          JOIN service_templates t ON t.id=request.template_id WHERE request.id=other.request_id AND t.kind='wash_fold')
        LEFT JOIN laundry_market_requests r ON r.id=other.request_id WHERE p.id=? GROUP BY p.id,p.available_lb`,
      [o.occurrence,o.id,o.profile_id]);
      if (!capacity||Math.ceil(weight/100)+Number(capacity.booked_lb)>Number(capacity.available_lb)) {
        throw marketInput('Measured weight exceeds available daily capacity. Review the schedule before confirming.');
      }
    }
    await run(db,'UPDATE laundry_market_orders SET verified_units=?,estimated_weight=0 WHERE id=?',[weight,o.id]);
    await event(db,o.id,user.id,'units_verified',String(weight/100));
    return;
  }
  if (action==='tag') {
    if (o.stage!=='booked'||o.verified_units||bags.length>=250||shipments.some(s=>s.state==='completed')) throw marketInput('Bag tagging is closed for this order.');
    const code=randomBytes(12).toString('hex');
    const result=await run(db,'INSERT INTO laundry_market_bags(order_id,code) VALUES(?,?)',[o.id,code]);
    await event(db,o.id,user.id,'bag_tagged','',result.insertId);
    return;
  }
  if (action==='scan') {
    const bag=bags.find(b=>b.code===body.bag);
    const to=body.state;
    if (typeof to!=='string'||!Object.hasOwn(bagTransitions,to)||!bag) throw marketInput('Scan a bag tag for this order.');
    if (bag.state===to) return;
    if (!bagTransition(bag.state,to,{pickup:hasPickup,delivery:hasDelivery,stage:o.stage})) throw marketInput('The bag cannot move to that custody step.');
    const leg=to==='collected'?'pickup':['outbound','delivered'].includes(to)&&hasDelivery?'delivery':null;
    const shipment=leg&&shipments.find(s=>s.leg===leg&&['scheduled','collected'].includes(s.state));
    if (leg&&!shipment) throw marketInput('Schedule the applicable shipment before recording custody.');
    if (to==='packed'&&!o.quality_result?.startsWith('Passed: ')) throw marketInput('Record a passing quality inspection before packing.');
    await run(db,'UPDATE laundry_market_bags SET state=? WHERE id=? AND order_id=?',[to,bag.id,o.id]);
    await event(db,o.id,user.id,'bag_'+to,'',bag.id,shipment?.id??null);
    return;
  }
  if (action==='quality') {
    const result=clean(body.note,600);
    if (o.stage!=='inspection'||!result||!['pass','fail'].includes(body.result)) throw marketInput('Record an inspection result and reason.');
    const status=body.result==='pass'?'inspection':'rework';
    if (body.result==='fail'&&bags.some(b=>b.state!=='processing')) throw marketInput('Finish inspection before packing any bags.');
    await run(db,'UPDATE laundry_market_orders SET quality_result=?,stage=? WHERE id=?',
      [(status==='inspection'?'Passed: ':'Failed: ')+result.slice(0,590),status,o.id]);
    await event(db,o.id,user.id,body.result==='pass'?'quality_passed':'quality_failed',result);
    return;
  }
  const targets={
    processing:(o.stage==='booked'&&o.verified_units&&good(bags,['received'])&&(!hasPickup||completed('pickup')))||o.stage==='rework',
    inspection:o.stage==='processing'&&good(bags,['processing']),
    packaged:o.stage==='inspection'&&o.quality_result?.startsWith('Passed: ')&&good(bags,['packed']),
    delivered:o.stage==='packaged'&&good(bags,['delivered'])&&(!hasDelivery||completed('delivery'))
  };
  if (typeof action!=='string'||!Object.hasOwn(targets,action)||!targets[action]) throw marketInput('Finish the required custody, weight, inspection or delivery steps first.');
  await run(db,'UPDATE laundry_market_orders SET stage=?,quality_result=IF(?=\'processing\',NULL,quality_result) WHERE id=?',[action,action,o.id]);
  await run(db,'UPDATE service_orders SET status=? WHERE id=? AND location_id=?',[advanceCore[action],o.service_order_id,o.location_id]);
  await event(db,o.id,user.id,action);
}

async function schedule(db,o,user,body,shipments) {
  const leg=body.leg,provider=body.provider,start=dateTime(body.start),end=dateTime(body.end);
  const expense=minorUnits(body.expense),driver=id(body.driver),courier=clean(body.courier??'',150),
    insurance=clean(body.insurance??'',180),until=dateOnly(body.insurance_until),ref=clean(body.reference??'',110);
  if (!['pickup','delivery'].includes(leg)||!hasLeg(o.fulfillment,leg)||!o.delivery_consent||!['internal','independent','external_manual'].includes(provider)||
    !start||!end||start.slice(0,10)<today()||start>=end||expense===null||expense<0||expense>100000000||ref===null||
    provider!=='internal'&&(!courier||!insurance||!until||until<end.slice(0,10))||provider==='external_manual'&&!ref||
    leg==='pickup'&&o.stage!=='booked'||leg==='delivery'&&!['booked','processing','inspection','rework','packaged'].includes(o.stage)) {
    throw marketInput('Confirm the shipment window, estimated expense, driver and applicable insurance.');
  }
  const old=shipments.find(s=>s.leg===leg);
  if (old&&!['scheduled','canceled'].includes(old.state)) throw marketInput('The recorded shipment is already in custody.');
  if (provider==='internal') {
    const membership=driver&&await one(db,'SELECT user_id FROM memberships WHERE user_id=? AND org_id=? FOR UPDATE',[driver,user.org_id]);
    const member=membership&&await memberAccess(user.org_id,driver,db);
    if (!member||!canOperateServices(member)||!locationAllowed(member,o.location_id)) throw marketInput('Assign an eligible driver at this location.');
    const overlap=await one(db,`SELECT s.id FROM laundry_market_shipments s JOIN laundry_market_orders o2 ON o2.id=s.order_id
      JOIN laundry_market_profiles p2 ON p2.id=o2.profile_id WHERE p2.org_id=? AND s.assigned_user_id=?
        AND s.id<>? AND s.state IN ('scheduled','collected') AND s.collection_window<? AND s.delivery_window>? LIMIT 1`,
    [user.org_id,driver,old?.id??0,end,start]);
    if (overlap) throw marketInput('This driver already has a stop in that window.');
  }
  const availability=manualDelivery.run('availability',{start,end});
  if (!availability.available) throw marketInput('Choose an available window.');
  const quote=manualDelivery.run('quote',{expense});
  const draft=manualDelivery.run('schedule',{start,end});
  const data=[provider,provider==='internal'?driver:null,courier||null,insurance||null,until,draft.start,draft.end,quote.fee,ref||null];
  const result=old?await run(db,`UPDATE laundry_market_shipments SET provider=?,assigned_user_id=?,courier_name=?,insurance_reference=?,
    insurance_until=?,collection_window=?,delivery_window=?,expense_minor=?,provider_reference=?,state='scheduled' WHERE id=? AND order_id=?`,
  [...data,old.id,o.id]):await run(db,`INSERT INTO laundry_market_shipments(provider,assigned_user_id,courier_name,insurance_reference,insurance_until,
    collection_window,delivery_window,expense_minor,provider_reference,order_id,leg) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[...data,o.id,leg]);
  await event(db,o.id,user.id,'shipment_scheduled',[leg,provider,start+' – '+end,ref].filter(Boolean).join(' · '),null,old?.id??result.insertId);
}
async function shipmentEvent(db,o,user,shipment,body,bags,assigned=false) {
  const action=body.action;
  if (!shipment||assigned&&shipment.assigned_user_id!==user.id) throw marketInput('Shipment unavailable.');
  let proofReference=null;
  if (shipment.provider!=='internal'&&shipment.insurance_until<today()&&action!=='cancel') throw marketInput('Verify current courier insurance.');
  if (action==='cancel'&&!assigned) {
    if (bags.some(b=>shipment.leg==='pickup'?b.state==='collected':b.state==='outbound')) throw marketInput('Return the bags before canceling the shipment.');
    manualDelivery.run('cancel',shipment);
  } else if (action==='collect') {
    const pickup=shipment.leg==='pickup';
    if (shipment.state!=='scheduled'||(pickup?o.stage!=='booked':o.stage!=='packaged')||!good(bags,pickup?['tagged','collected']:['packed','outbound'])) {
      throw marketInput('Confirm the full bag count before collecting.');
    }
    for (const b of bags) if (b.state===(pickup?'tagged':'packed')) {
      const next=pickup?'collected':'outbound';
      await run(db,'UPDATE laundry_market_bags SET state=? WHERE id=? AND order_id=?',[next,b.id,o.id]);
      await event(db,o.id,user.id,'bag_'+next,'',b.id,shipment.id);
    }
  } else if (action==='complete') {
    if (shipment.state!=='collected') throw marketInput('Record shipment collection first.');
    const proof=manualDelivery.run('proof',{proof:clean(body.proof,500)});
    proofReference=proof.reference;
    await run(db,'UPDATE laundry_market_shipments SET proof_reference=? WHERE id=? AND order_id=?',[proofReference,shipment.id,o.id]);
    const pickup=shipment.leg==='pickup';
    if (!good(bags,pickup?['collected','received']:['outbound','delivered'])) throw marketInput('Confirm physical custody of all bags.');
    for (const b of bags) if (b.state===(pickup?'collected':'outbound')) {
      const next=pickup?'received':'delivered';
      await run(db,'UPDATE laundry_market_bags SET state=? WHERE id=? AND order_id=?',[next,b.id,o.id]);
      await event(db,o.id,user.id,'bag_'+next,'',b.id,shipment.id);
    }
  } else throw marketInput('Choose an authorized shipment action.');
  const status={cancel:'canceled',collect:'collected',complete:'completed'}[action];
  await run(db,'UPDATE laundry_market_shipments SET state=? WHERE id=? AND order_id=?',[status,shipment.id,o.id]);
  await event(db,o.id,user.id,'shipment_'+status,[shipment.leg,proofReference].filter(Boolean).join(' · '),null,shipment.id);
}
export async function changeMarketOrder(user,location,key,body) {
  return transaction(async db=>{
    const o=await marketOrder(db,user,location,key,true);
    if (!o) throw marketInput('Order unavailable.');
    const [bags,shipments]=await Promise.all([
      run(db,'SELECT * FROM laundry_market_bags WHERE order_id=? FOR UPDATE',[key]),
      run(db,'SELECT * FROM laundry_market_shipments WHERE order_id=? FOR UPDATE',[key])
    ]);
    if (body.action==='schedule') return schedule(db,o,user,body,shipments);
    if (['collect','complete','cancel'].includes(body.action)) return shipmentEvent(db,o,user,shipments.find(s=>s.id===id(body.shipment)),body,bags);
    if (body.action==='complaint') {
      const complaint=id(body.complaint),status=body.status,note=clean(body.note,800);
      const r=await one(db,'SELECT id FROM laundry_market_complaints WHERE order_id=? AND id=?',[o.id,complaint]);
      const refund=status==='refund_requested'?minorUnits(body.refund):null;
      const price=json(o.pricing);
      if (!r||!['investigating','rework','refund_requested','resolved'].includes(status)||!note||
        status==='refund_requested'&&(!refund||refund>price.total)) throw marketInput('Record a resolution or a valid refund request.');
      await run(db,'UPDATE laundry_market_complaints SET status=?,resolution=?,refund_minor=? WHERE order_id=? AND id=?',[status,note,refund,o.id,complaint]);
      await event(db,o.id,user.id,'complaint_'+status);
      return;
    }
    if (body.action==='rework_cycle') {
      const approved=await one(db,"SELECT id FROM laundry_market_complaints WHERE order_id=? AND status='rework' LIMIT 1",[key]);
      if (!approved||!['delivered','closed'].includes(o.stage)||!good(bags,['delivered'])||body.received!=='yes') {
        throw marketInput('Approve rework and confirm that all bags are back at the facility.');
      }
      const delivery=shipments.find(s=>s.leg==='delivery');
      if (delivery) await run(db,"UPDATE laundry_market_shipments SET state='canceled',proof_reference=NULL WHERE id=? AND order_id=?",[delivery.id,key]);
      for (const b of bags) {
        await run(db,"UPDATE laundry_market_bags SET state='processing' WHERE id=? AND order_id=?",[b.id,key]);
        await event(db,key,user.id,'bag_received_for_rework','',b.id);
      }
      await run(db,"UPDATE laundry_market_orders SET stage='rework',quality_result=NULL WHERE id=?",[key]);
      await run(db,"UPDATE service_orders SET status='in_progress' WHERE id=? AND location_id=?",[o.service_order_id,location]);
      await event(db,key,user.id,'rework_received');
      return;
    }
    return progress(db,o,user,body,bags,shipments);
  });
}

export const driverSQL=`SELECT s.*,o.id AS order_key,o.stage,o.occurrence,p.location_id,p.org_id,p.name AS provider,r.address,r.customer,r.phone
  FROM laundry_market_shipments s JOIN laundry_market_orders o ON o.id=s.order_id
  JOIN laundry_market_profiles p ON p.id=o.profile_id JOIN laundry_market_requests r ON r.id=o.request_id`;
export async function driverJobs(user) {
  const scope=scopedSql(user,'p.location_id');
  return query(driverSQL+` WHERE p.org_id=? AND s.assigned_user_id=? AND s.state IN ('scheduled','collected') AND r.delivery_consent=1`+
    scope.sql+' ORDER BY s.collection_window LIMIT 100',[user.org_id,user.id,...scope.values]);
}
export async function driverAction(user,key,body) {
  return transaction(async db=>{
    const match=await one(db,driverSQL+' WHERE s.id=? AND p.org_id=? AND s.assigned_user_id=? AND r.delivery_consent=1',
      [key,user.org_id,user.id]);
    if (!match||!locationAllowed(user,match.location_id)) throw marketInput('This stop is not assigned to you.');
    const o=await marketOrder(db,user,match.location_id,match.order_key,true);
    if (!o) throw marketInput('Order unavailable.');
    const s=await one(db,'SELECT * FROM laundry_market_shipments WHERE id=? AND order_id=? FOR UPDATE',[key,o.id]);
    const bags=await run(db,'SELECT * FROM laundry_market_bags WHERE order_id=? FOR UPDATE',[o.id]);
    return shipmentEvent(db,o,user,s,body,bags,true);
  });
}
