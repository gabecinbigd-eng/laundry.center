import { random } from './auth.mjs';
import { validCode, validEmail } from './account-security.mjs';
import { query, transaction } from './db.mjs';
import { dateOnly } from './fleet.mjs';
import { minorUnits } from './payment-connectors.mjs';

export const kinds = {wash_fold:'Wash and fold',dry_cleaning:'Dry cleaning'};
export const labels = {received:'Received',accepted:'Accepted',in_progress:'In progress',ready:'Ready',completed:'Completed',
  canceled:'Canceled',cleaner_sent:'Sent to cleaner',cleaner_returned:'Returned from cleaner',
  pickup_scheduled:'Pickup scheduled',delivery_scheduled:'Delivery scheduled',pickup_completed:'Pickup completed',delivery_completed:'Delivery completed'};
export const fulfillmentModes = {dropoff:'Drop off and collect at the store',pickup:'Pickup and collect at the store',
  delivery:'Drop off and receive delivery',both:'Pickup and delivery'};
export const nextStatus = {received:'accepted',accepted:'in_progress',in_progress:'ready',ready:'completed'};
export const asRecord = value=>typeof value==='string'?JSON.parse(value):value;
export const serviceError = message=>Object.assign(new Error(message),{code:'SERVICE_INPUT'});
export const id = value=>typeof value==='string' && /^[1-9]\d{0,9}$/.test(value) && Number(value)<=2147483647?Number(value):null;
export const clean = (value,max)=>typeof value==='string' && value.length<=max?value.trim():null;
export const hasLeg = (mode,leg)=>mode==='both' || mode===leg;
export const quantity = (value,kind)=>{
  const amount=minorUnits(value);
  return amount>0 && amount<=1000000 && (kind!=='dry_cleaning' || amount%100===0)?amount:null;
};

export function readTemplate(body) {
  const name=clean(body.name,140), kind=body.kind;
  const unit=minorUnits(body.unit), minimum=minorUnits(body.minimum||'0');
  const pickupFee=minorUnits(body.pickup_fee||'0'), deliveryFee=minorUnits(body.delivery_fee||'0');
  const commission=kind==='dry_cleaning'?minorUnits(body.commission):0;
  const cleaner=kind==='dry_cleaning'?id(body.cleaner):null;
  if (!name || typeof kind!=='string' || !Object.hasOwn(kinds,kind) || !(unit>0) || unit>100000000 ||
      [minimum,pickupFee,deliveryFee].some(value=>value===null || value<0 || value>100000000) || commission===null || commission<0 || commission>10000 ||
      (kind==='dry_cleaning' && !cleaner)) return null;
  return {name,kind,unit,minimum,pickupFee,deliveryFee,commission,cleaner,active:body.active==='1'};
}
export function pricingFor(template,units,mode='dropoff') {
  const base=Math.max(template.minimum_minor,Math.round(template.unit_minor*units/100));
  const transport=(hasLeg(mode,'pickup')?Number(template.pickup_minor||0):0)+(hasLeg(mode,'delivery')?Number(template.delivery_minor||0):0);
  const commission=template.kind==='dry_cleaning'?Math.round(base*template.commission_bps/10000):0;
  return {total:base+transport,transport,commission,cleanerPayout:template.kind==='dry_cleaning'?base-commission:0};
}
export function serviceProfit(template,units,operating,mode='dropoff') {
  const price=pricingFor(template,units,mode);
  const profit=price.total-price.cleanerPayout-operating;
  return {...price,profit,margin:price.total?profit/price.total*100:null};
}

export function readIntake(body) {
  const customer=clean(body.customer,150), email=clean(body.email,254)?.toLowerCase();
  const phone=clean(body.phone??'',40), notes=clean(body.notes??'',1000), address=clean(body.address??'',300);
  const mode=body.fulfillment, template=id(body.template), submission=body.submission;
  const pickup=hasLeg(mode,'pickup')?dateOnly(body.pickup_date):null;
  const delivery=hasLeg(mode,'delivery')?dateOnly(body.delivery_date):null;
  const itemCount=body.items?quantity(body.items,'dry_cleaning')/100:null;
  if (!validCode(submission) || !template || !customer || !validEmail(email) || phone===null || notes===null ||
      address===null || typeof mode!=='string' || !Object.hasOwn(fulfillmentModes,mode) || (mode!=='dropoff' && !address) ||
      (hasLeg(mode,'pickup') && !pickup) || (hasLeg(mode,'delivery') && !delivery) ||
      (pickup && delivery && pickup>delivery) || (body.items && !itemCount)) return null;
  return {customer,email,phone,notes,address:mode==='dropoff'?'':address,mode,template,submission,pickup,delivery,itemCount};
}

export async function appendServiceEvent(db,order,actor,event,note='',notify=false) {
  const result=await query('INSERT INTO service_order_events(order_id,actor_id,event_type,note,occurred_at) VALUES (?,?,?,?,UTC_TIMESTAMP())',
    [order,actor,event,note],db);
  if (!notify) return null;
  await query('INSERT INTO service_notification_jobs(event_id,order_id,next_attempt_at) VALUES (?,?,UTC_TIMESTAMP())',[result.insertId,order],db);
  return result.insertId;
}

export async function acceptIntake(location,input,actor,run=transaction) {
  return run(async db=>{
    const [site]=await query('SELECT services_code FROM locations WHERE id=? AND org_id=? FOR UPDATE',[location.id,location.org_id],db);
    if (!site || (!actor && site.services_code!==location.services_code)) throw serviceError('This order page is unavailable.');
    const [existing]=await query('SELECT id,tracking_code FROM service_orders WHERE location_id=? AND submission_code=?',
      [location.id,input.submission],db);
    if (existing) return existing;
    const [template]=await query(`SELECT t.* FROM service_templates t LEFT JOIN service_cleaners c ON c.id=t.cleaner_id AND c.location_id=t.location_id
      WHERE t.location_id=? AND t.id=? AND t.active=1 AND (t.kind='wash_fold' OR c.active=1) FOR UPDATE`,[location.id,input.template],db);
    if (!template) throw serviceError('Select an available service.');
    if (template.kind==='dry_cleaning' && !input.itemCount) throw serviceError('Enter the item count for dry cleaning.');
    const tracking_code=random();
    const pricing=JSON.stringify({kind:template.kind,name:template.name,currency:template.currency,unit_minor:template.unit_minor,
      minimum_minor:template.minimum_minor,pickup_minor:template.pickup_minor,delivery_minor:template.delivery_minor,commission_bps:template.commission_bps});
    const result=await query(`INSERT INTO service_orders (location_id,template_id,cleaner_id,submission_code,tracking_code,pricing,
      customer,customer_email,phone,fulfillment,address,requested_pickup,requested_delivery,requested_items,notes,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP())`,
      [location.id,template.id,template.cleaner_id,input.submission,tracking_code,pricing,input.customer,input.email,
        input.phone,input.mode,input.address,input.pickup,input.delivery,template.kind==='dry_cleaning'?input.itemCount:null,input.notes],db);
    const event=await appendServiceEvent(db,result.insertId,actor,'received','',true);
    return {id:result.insertId,tracking_code,event};
  });
}

export function readOrderChange(order,body,stops) {
  const action=body.action;
  if (action==='tags') {
    const value=clean(body.tags,400);
    if (value===null) throw serviceError('Tags must be 400 characters or fewer.');
    const tags=[...new Set(value.split(',').map(tag=>tag.trim()).filter(Boolean))];
    if (tags.length>12 || tags.some(tag=>tag.length>30)) throw serviceError('Use up to 12 comma-separated tags of 30 characters each.');
    return {event:null,columns:['tags'],values:[tags.join(', ')]};
  }
  if (['cleaner_sent','cleaner_returned'].includes(action)) {
    const sent=action==='cleaner_sent';
    const reference=clean(body.reference??'',150);
    if (!order.cleaner_id || order.status!=='in_progress' ||
      (sent?Boolean(order.cleaner_sent_at):!order.cleaner_sent_at||Boolean(order.cleaner_returned_at)) ||
      reference===null || (sent && !reference)) throw serviceError('Check handoff sequence and enter the cleaner reference.');
    return {event:action,note:reference||'',clock:sent?'cleaner_sent_at':'cleaner_returned_at',
      columns:sent?['cleaner_reference']:[],values:sent?[reference]:[]};
  }
  if (typeof action!=='string' || !(action===nextStatus[order.status] || (action==='canceled' && ['received','accepted','in_progress','ready'].includes(order.status)))) {
    throw serviceError('This order status changed. Reload the order.');
  }
  if (action==='canceled' && order.cleaner_sent_at && !order.cleaner_returned_at) throw serviceError('Record the cleaner return before canceling.');
  if (action==='ready' && order.cleaner_id && !order.cleaner_returned_at) throw serviceError('Record the return from the partner cleaner first.');
  if (action==='in_progress' && hasLeg(order.fulfillment,'pickup') && !stops.some(stop=>stop.kind==='pickup' && stop.completed_at)) {
    throw serviceError('Complete the pickup stop before processing this order.');
  }
  if (action==='completed' && hasLeg(order.fulfillment,'delivery') && !stops.some(stop=>stop.kind==='delivery' && stop.completed_at)) {
    throw serviceError('Complete the delivery stop before completing this order.');
  }
  const sample={event:action,columns:['status'],values:[action],notify:true};
  if (action==='accepted') {
    const template=asRecord(order.pricing);
    const units=quantity(body.units,template.kind);
    if (!units) throw serviceError('Enter the measured weight or confirmed item count.');
    const price=pricingFor(template,units,order.fulfillment);
    sample.columns.push('units_hundredths','total_minor','commission_minor');
    sample.values.push(units,price.total,price.commission);
  }
  return sample;
}

export async function changeServiceOrder(locationId,orderId,user,body,run=transaction) {
  return run(async db=>{
    const [order]=await query('SELECT * FROM service_orders WHERE id=? AND location_id=? FOR UPDATE',[orderId,locationId],db);
    if (!order) return null;
    if (order.marketplace_managed) throw serviceError('Manage this order from the marketplace desk.');
    const stops=await query('SELECT kind,completed_at FROM service_route_stops WHERE order_id=?',[orderId],db);
    const change=readOrderChange(order,body,stops);
    const fields=change.columns.map(key=>key+'=?');
    if (change.clock) fields.push(change.clock+'=UTC_TIMESTAMP()');
    await query('UPDATE service_orders SET '+fields.join(',')+' WHERE id=?',[...change.values,orderId],db);
    if (change.event==='canceled') await query('DELETE FROM service_route_stops WHERE order_id=? AND completed_at IS NULL',[orderId],db);
    const event=change.event?await appendServiceEvent(db,orderId,user,change.event,change.note,change.notify):null;
    return {event};
  });
}
