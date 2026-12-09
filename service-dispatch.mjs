import { random } from './auth.mjs';
import { mailConfigured, sendAccountMail } from './account-security.mjs';
import { query, transaction } from './db.mjs';
import { dateOnly } from './fleet.mjs';
import { appendServiceEvent, clean, hasLeg, id, labels, serviceError } from './location-services.mjs';

export function readRoute(body) {
  const date=dateOnly(body.date), label=clean(body.label,150);
  const time=value=>typeof value==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  const driver=id(body.driver);
  return date && label && time(body.start) && time(body.end) && body.start<body.end && (!body.driver || driver) ?
    {date,label,start:body.start,end:body.end,driver} : null;
}

export async function setServiceStop(location,orderId,actor,body,run=transaction) {
  const leg=body.leg, routeId=id(body.route), position=id(body.position);
  if (!['pickup','delivery'].includes(leg)) throw serviceError('Choose pickup or delivery.');
  return run(async db=>{
    const [order]=await query('SELECT * FROM service_orders WHERE id=? AND location_id=? FOR UPDATE',[orderId,location],db);
    if (!order) return null;
    if (order.marketplace_managed) throw serviceError('Manage this order from the marketplace desk.');
    if (!hasLeg(order.fulfillment,leg) || ['canceled','completed'].includes(order.status)) throw serviceError('This order cannot use that route stop.');
    const [existing]=await query('SELECT * FROM service_route_stops WHERE order_id=? AND kind=? FOR UPDATE',[orderId,leg],db);
    if (existing?.completed_at) throw serviceError('This stop is already completed.');
    if (body.action==='complete') {
      if (!existing || (leg==='delivery' ? order.status!=='ready' : !['received','accepted'].includes(order.status))) {
        throw serviceError('Schedule the stop first. Delivery requires a ready order.');
      }
      await query('UPDATE service_route_stops SET completed_at=UTC_TIMESTAMP() WHERE id=?',[existing.id],db);
      return {event:await appendServiceEvent(db,orderId,actor,leg+'_completed','',true)};
    }
    if (body.action!=='schedule' || !routeId || !position || position>65535) throw serviceError('Choose a route and stop position.');
    const [route]=await query('SELECT id,route_on,window_start,window_end FROM service_routes WHERE id=? AND location_id=? FOR UPDATE',
      [routeId,location],db);
    if (!route) throw serviceError('Choose a route belonging to this location.');
    const [other]=await query(`SELECT r.route_on,r.window_start,r.window_end FROM service_route_stops s
      JOIN service_routes r ON r.id=s.route_id WHERE s.order_id=? AND s.kind=?`,[orderId,leg==='pickup'?'delivery':'pickup'],db);
    if (other) {
      const pickup=leg==='pickup'?route:other, delivery=leg==='delivery'?route:other;
      if (pickup.route_on>delivery.route_on || (pickup.route_on===delivery.route_on && pickup.window_end>delivery.window_start)) {
        throw serviceError('Schedule delivery after the pickup window.');
      }
    }
    if (existing) {
      await query('UPDATE service_route_stops SET route_id=?,position=? WHERE id=?',[routeId,position,existing.id],db);
    } else {
      await query('INSERT INTO service_route_stops(route_id,order_id,kind,position) VALUES (?,?,?,?)',[routeId,orderId,leg,position],db);
    }
    const window=route.route_on+' '+route.window_start.slice(0,5)+'–'+route.window_end.slice(0,5)+' local time';
    return {event:await appendServiceEvent(db,orderId,actor,leg+'_scheduled',window,true)};
  });
}

export async function deliverServiceNotification(event,origin,{db,configured=mailConfigured,send=sendAccountMail}={}) {
  if (!event || !configured()) return false;
  const lease=random();
  const claimed=await query(`UPDATE service_notification_jobs SET lease=?,lease_until=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 2 MINUTE),
    attempts=attempts+1 WHERE event_id=? AND sent_at IS NULL AND next_attempt_at<=UTC_TIMESTAMP()
    AND (lease_until IS NULL OR lease_until<=UTC_TIMESTAMP())`,[lease,event],db);
  if (!claimed.affectedRows) return false;
  const [row]=await query(`SELECT j.attempts,e.event_type,e.note,o.customer_email,o.tracking_code,l.name FROM service_notification_jobs j
    JOIN service_order_events e ON e.id=j.event_id JOIN service_orders o ON o.id=j.order_id JOIN locations l ON l.id=o.location_id
    WHERE j.event_id=?`,[event],db);
  const status=labels[row.event_type];
  const note=row.event_type.endsWith('_scheduled')?'\n'+row.note:'';
  const sent=await send(row.customer_email,'Laundry order · '+status,
    row.name+' · '+status+note+'\n\nCheck your order:\n'+origin+'/service-order/'+row.tracking_code,'laundrocat-service-event-'+event);
  if (sent) {
    await query('UPDATE service_notification_jobs SET sent_at=UTC_TIMESTAMP(),lease=NULL,lease_until=NULL WHERE event_id=? AND lease=?',
      [event,lease],db);
  } else {
    const delay=Math.min(86400,300*2**Math.min(row.attempts-1,9));
    await query(`UPDATE service_notification_jobs SET next_attempt_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL ? SECOND),
      lease=NULL,lease_until=NULL WHERE event_id=? AND lease=?`,[delay,event,lease],db);
  }
  return sent;
}
