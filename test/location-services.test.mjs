import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { pool } from '../db.mjs';
import { pricingFor, readIntake, readOrderChange, readTemplate, serviceProfit } from '../location-services.mjs';
import { deliverServiceNotification, readRoute, setServiceStop } from '../service-dispatch.mjs';
import { serviceDesk, serviceOrderPage } from '../location-services-views.mjs';
import { registerLocationServices } from '../location-services-routes.mjs';

const location={id:7,org_id:2,name:'Teague Laundry',services_code:'a'.repeat(64),address_line_1:'100 Main Street'};
const wash={id:8,kind:'wash_fold',name:'Wash and fold',currency:'USD',unit_minor:175,minimum_minor:1800,pickup_minor:400,delivery_minor:500,commission_bps:0,cleaner_id:null};
const dry={...wash,id:9,kind:'dry_cleaning',name:'Suit cleaning',unit_minor:1200,minimum_minor:0,commission_bps:2500,cleaner_id:4};
const input={template:'8',submission:'b'.repeat(64),customer:'Guest <Name>',email:'customer@example.test',phone:'555-5555',
  fulfillment:'both',address:'20 Private Lane',pickup_date:'2026-12-10',delivery_date:'2026-12-11',notes:'Sensitive items'};

test('pricing uses measured quantity, minimums, transport fees and commission on cleaning only',()=>{
  assert.deepEqual(pricingFor(wash,1050,'both'),{total:2738,transport:900,commission:0,cleanerPayout:0});
  assert.equal(pricingFor(wash,100).total,1800);
  assert.deepEqual(serviceProfit(dry,200,200,'both'),{total:3300,transport:900,commission:600,cleanerPayout:1800,profit:1300,margin:1300/3300*100});
  assert.equal(readTemplate({name:'Partner items',kind:'dry_cleaning',unit:'10.00',commission:'15.00'}),null);
  assert.equal(readTemplate({name:'Partner items',kind:'dry_cleaning',unit:'10.00',commission:'15.25',cleaner:'5'}).commission,1525);
});

test('order transitions validate actual measurements, partner handoff, pickup and delivery completion',()=>{
  const received={status:'received',pricing:JSON.stringify(dry),cleaner_id:4,fulfillment:'both'};
  assert.throws(()=>readOrderChange(received,{action:'accepted',units:'1.5'},[]),/quantity|item count/);
  assert.deepEqual(readOrderChange(received,{action:'accepted',units:'2'},[]).values,['accepted',200,3300,600]);
  assert.throws(()=>readOrderChange({...received,status:'accepted'},{action:'in_progress'},[]),/pickup/);
  assert.equal(readOrderChange({...received,status:'accepted'},{action:'in_progress'},[{kind:'pickup',completed_at:'now'}]).event,'in_progress');
  const processing={...received,status:'in_progress'};
  assert.throws(()=>readOrderChange(processing,{action:'ready'},[]),/return/);
  assert.throws(()=>readOrderChange(processing,{action:'cleaner_sent'},[]),/reference/);
  assert.equal(readOrderChange(processing,{action:'cleaner_sent',reference:'BAG-9'},[]).clock,'cleaner_sent_at');
  assert.throws(()=>readOrderChange({...processing,cleaner_sent_at:'now'},{action:'canceled'},[]),/before canceling/);
  assert.equal(readOrderChange({...processing,cleaner_sent_at:'now'},{action:'cleaner_returned'},[]).clock,'cleaner_returned_at');
  assert.throws(()=>readOrderChange({...received,status:'ready'},{action:'completed'},[]),/delivery/);
  assert.throws(()=>readOrderChange({...received,status:'completed'},{},[]),/status changed/);
  assert.deepEqual(readOrderChange(received,{action:'tags',tags:' Rush, hanger, Rush '},[]).values,['Rush, hanger']);
});

test('intake and dispatch validate fulfillment details and local date windows',()=>{
  assert.ok(readIntake(input));
  assert.equal(readIntake({...input,delivery_date:'2026-12-09'}),null);
  assert.equal(readIntake({...input,address:''}),null);
  assert.equal(readIntake({...input,email:'broken'}),null);
  assert.equal(readIntake({...input,fulfillment:'dropoff'}).address,'');
  assert.equal(readRoute({date:'2026-12-09',label:'Morning',start:'09:00',end:'08:00'}),null);
  assert.ok(readRoute({date:'2026-12-09',label:'Morning',start:'08:00',end:'09:00',driver:'10'}));
});

test('dispatch can assign future stops at the location and cannot deliver an order before it is ready',async()=>{
  const order={id:12,fulfillment:'both',status:'in_progress'};
  const stops=[];
  const run=work=>work({async execute(sql,values) {
    if (sql.startsWith('SELECT * FROM service_orders')) return [[order]];
    if (sql.startsWith('SELECT * FROM service_route_stops')) return [stops.filter(stop=>stop.kind===values[1])];
    if (sql.startsWith('SELECT id,route_on')) return [[...(values[0]===1?[{id:1,route_on:'2026-12-11',window_start:'09:00:00',window_end:'12:00:00'}]:[])]];
    if (sql.startsWith('SELECT r.route_on')) return [[]];
    if (sql.startsWith('INSERT INTO service_route_stops')) { stops.push({id:8,kind:values[2],position:values[3]});return [{}];}
    if (sql.startsWith('UPDATE service_route_stops SET completed_at')) {stops[0].completed_at='now';return [{}];}
    if (sql.startsWith('INSERT INTO service_order_events')) return [{insertId:66}];
    if (sql.startsWith('INSERT INTO service_notification_jobs')) return [{}];
    assert.fail(sql);
  }});
  await assert.rejects(setServiceStop(7,12,1,{leg:'delivery',action:'schedule',route:'3',position:'2'},run),/this location/);
  assert.equal((await setServiceStop(7,12,1,{leg:'delivery',action:'schedule',route:'1',position:'2'},run)).event,66);
  assert.equal(stops[0].position,2);
  await assert.rejects(setServiceStop(7,12,1,{leg:'delivery',action:'complete'},run),/ready/);
  order.status='ready';
  await setServiceStop(7,12,1,{leg:'delivery',action:'complete'},run);
  await assert.rejects(setServiceStop(7,12,1,{leg:'delivery',action:'complete'},run),/already completed/);
});

test('public order flow is rate-limited, idempotent and exposes only tracking details',async()=>{
  let order, jobs=0, deliveries=0, blocked=false, template=wash;
  async function execute(sql,values=[]) {
    if (sql.startsWith('SELECT id,org_id,name,services_code')) return [[...(values[0]===location.services_code?[location]:[])]];
    if (sql.startsWith('SELECT services_code FROM locations')) return [[location]];
    if (sql.startsWith('SELECT t.*')) return [[template]];
    if (sql.startsWith('SELECT id,tracking_code')) return [order?[order]:[]];
    if (sql.startsWith('INSERT INTO service_orders')) {
      order={id:12,tracking_code:values[4],pricing:values[5],customer:values[6],customer_email:values[7],address:values[10],
        status:'received',location:location.name,total_minor:null};
      return [{insertId:order.id}];
    }
    if (sql.startsWith('INSERT INTO service_order_events')) return [{insertId:99}];
    if (sql.startsWith('INSERT INTO service_notification_jobs')) {jobs++;return [{}];}
    if (sql.startsWith('SELECT o.id,o.status,o.pricing')) return [[...(values[0]===order?.tracking_code?[order]:[])]];
    if (sql.startsWith('SELECT s.kind,s.completed_at')) return [[]];
    assert.fail(sql);
  }
  const save={execute:pool.execute,getConnection:pool.getConnection};
  pool.execute=execute;
  pool.getConnection=async()=>({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}});
  const origin='https://laundrocat.example';
  const app=express();
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{res.page=(_,html)=>res.send(html);next();});
  registerLocationServices(app,{origin,privatePage:(_req,res)=>res.sendStatus(401),protectedWrite:(_req,res)=>res.sendStatus(403),
    limit:async()=>!blocked,notify:async()=>{deliveries++;}});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const host='http://127.0.0.1:'+server.address().port, path='/services/location/'+location.services_code;
  const call=(url,body,site=origin)=>fetch(host+url,{headers:{Origin:site},redirect:'manual',method:body?'POST':'GET',
    body:body?new URLSearchParams(body):undefined});
  try {
    const preview=await call(path);
    assert.equal(preview.headers.get('x-robots-tag'),'noindex');
    assert.match(await preview.text(),/\$1\.75\/lb/);
    assert.equal((await call(path,input,'https://elsewhere.example')).status,403);
    blocked=true;
    assert.equal((await call(path,input)).status,429);
    blocked=false;
    const result=await call(path,input);
    assert.equal(result.status,303);
    assert.equal((await call(path,input)).headers.get('location'),result.headers.get('location'));
    assert.equal(jobs,1);
    assert.equal(deliveries,1);
    template={...wash,unit_minor:999};
    assert.equal(JSON.parse(order.pricing).unit_minor,175);
    const tracking=await call(result.headers.get('location'));
    const html=await tracking.text();
    assert.match(html,/Received/);
    assert.doesNotMatch(html,/customer@example|Private Lane/);
  } finally {
    Object.assign(pool,save);
    await new Promise(resolve=>server.close(resolve));
  }
});

test('customer status notification uses a retry lease and a stable tracking link',async()=>{
  const operations=[];
  const db={async execute(sql,values) {
    operations.push({sql,values});
    if (sql.startsWith('SELECT j.attempts')) return [[{attempts:1,event_type:'pickup_scheduled',note:'2026-12-12 09:00–11:00 local time',
      customer_email:input.email,tracking_code:'f'.repeat(64),name:'Teague Laundry'}]];
    return [{affectedRows:1}];
  }};
  const sent=await deliverServiceNotification(6,'https://laundrocat.example',{db,configured:()=>true,send:async(to,subject,content,key)=>{
    assert.equal(to,input.email);
    assert.match(subject,/Pickup scheduled/);
    assert.match(content,/\/service-order\/f{64}/);
    assert.equal(key,'laundrocat-service-event-6');
    return true;
  }});
  assert.equal(sent,true);
  assert.match(operations.at(-1).sql,/sent_at=UTC_TIMESTAMP/);
});

test('operations views show dispatch controls to staff and pricing controls to owners',()=>{
  const owner={id:1,role:'owner',paid_workspace:1,csrf:'csrf'};
  const staff={...owner,role:'staff'};
  const view={orders:[],templates:[dry],cleaners:[],routes:[],stops:[],staff:[],day:'2026-12-11'};
  assert.match(serviceDesk(staff,location,view),/Pickup and delivery routes/);
  assert.doesNotMatch(serviceDesk(staff,location,view),/Save pricing template/);
  assert.match(serviceDesk(owner,location,view),/Profitability calculator/);
  const order={...input,id:40,pricing:dry,status:'in_progress',cleaner_id:4,cleaner:'Partner',
    cleaner_sent_at:'2026-12-11',units_hundredths:200,total_minor:3300,commission_minor:600,
    tracking_code:'e'.repeat(64)};
  const html=serviceOrderPage(staff,location,order,{events:[],stops:[],routes:[]});
  assert.match(html,/Record cleaner return/);
  assert.match(html,/Cleaner payout\s+\$18\.00/);
});
