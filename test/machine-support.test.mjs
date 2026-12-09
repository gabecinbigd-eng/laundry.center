import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { pool } from '../db.mjs';
import { parseCustomerReport, uptimePercentage } from '../machine-support.mjs';
import { registerMachineSupport } from '../machine-support-routes.mjs';
import { deliverMachineNotification } from '../machine-notifications.mjs';
import { serviceHistory } from '../service.mjs';
import { workspace } from '../views.mjs';

const code = 'a'.repeat(64);
const submission = 'b'.repeat(64);
const origin = 'https://laundrocat.example';
const owner = {id:7,org_id:1,role:'owner',csrf:'session-csrf',paid_workspace:1,name:'Wash House'};

test('refund validation requires a reply email and all reports need bounded details', () => {
  const refund = {kind:'refund',submission,details:' Machine stopped. ',email:'GUEST@example.com'};
  assert.deepEqual(parseCustomerReport(refund),{kind:'refund',submission,details:'Machine stopped.',email:'guest@example.com'});
  assert.equal(parseCustomerReport({...refund,email:''}),null);
  assert.equal(parseCustomerReport({...refund,details:'x'.repeat(1001)}),null);
  assert.equal(parseCustomerReport({...refund,submission:'invalid'}),null);
  assert.equal(parseCustomerReport({...refund,kind:'problem',email:''}).email,null);
});

test('fleet uptime rounds to a tenth and distinguishes no observation from complete downtime', () => {
  assert.equal(uptimePercentage(0,0),null);
  assert.equal(uptimePercentage(100,0),100);
  assert.equal(uptimePercentage(100,101),0);
  assert.equal(uptimePercentage(86400,1000),98.8);
  assert.match(workspace(owner,[{id:17,name:'Washer 4',uptime:98.8,is_down:1}],[],[],[]),
    /Out of service · 30-day uptime 98\.8%/);
});

test('owner email is leased and retried without sending the customer email or report details', async () => {
  const operations = [];
  const recipients = [{email:'owner@example.com',name:'Washer 4',location:'Main',summary:'Customer refund request',attempts:2}];
  const db = {async execute(sql,values) {
    operations.push({sql,values});
    if (sql.includes('SET attempts=attempts+1')) return [{affectedRows:1}];
    if (sql.startsWith('SELECT DISTINCT')) return [recipients];
    return [{affectedRows:1}];
  }};
  const send = async (to,subject,body,key)=>{
    assert.deepEqual(to,['owner@example.com']);
    assert.match(subject,/Work order #57/);
    assert.match(body,/\/workspace#work-order-57/);
    assert.equal(key,'laundrocat-machine-report-57');
    return false;
  };
  assert.equal(await deliverMachineNotification(57,origin,{db,send,configured:()=>true}),false);
  assert.match(operations.at(-1).sql,/next_attempt_at/);
  assert.equal(operations.at(-1).values[0],600);
  assert.equal(await deliverMachineNotification(57,origin,{db,send:async()=>true,configured:()=>true}),true);
  assert.match(operations.at(-1).sql,/sent_at=UTC_TIMESTAMP/);
});

test('QR page accepts a no-login refund, rate limits reads and writes, and records one work order', async () => {
  const state = {report:null,outbox:[],orders:[],events:[],emails:[],down:null,block:null};
  async function execute(sql,values=[]) {
    if (sql.startsWith('SELECT name FROM assets')) return [[...(values[0]===code?[{name:'Washer <4>'}]:[])]];
    if (sql.startsWith('SELECT id FROM assets WHERE support_code')) return [[...(values[0]===code?[{id:17}]:[])]];
    if (sql.startsWith('SELECT id,name,support_code FROM assets')) {
      return [[...(values[0]===17 && values[1]===1?[{id:17,name:'Washer 4',support_code:code}]:[])]];
    }
    if (sql.startsWith('SELECT id FROM assets WHERE id=? AND org_id=')) {
      return [[...(values[0]===17 && values[1]===1?[{id:17}]:[])]];
    }
    if (sql.startsWith('SELECT order_id FROM machine_customer_reports')) {
      return [[...(state.report?.[2]===values[1]?[{order_id:state.report[0]}]:[])]];
    }
    if (sql.startsWith('INSERT INTO work_orders')) {
      state.orders.push(values);
      return [{insertId:57}];
    }
    if (sql.startsWith('SELECT w.id,w.asset_id,w.summary')) {
      return [[{id:57,asset_id:17,status:'reported',summary:state.orders[0][1],reported_at:'now',
        customer_report:state.report[3],details:state.report[4],customer_email:state.report[5]}]];
    }
    if (sql.startsWith('INSERT INTO machine_customer_reports')) state.report = values;
    else if (sql.startsWith('INSERT INTO machine_report_notifications')) state.outbox.push(values[0]);
    else if (sql.startsWith('SELECT id FROM machine_downtime')) return [state.down?[state.down]:[]];
    else if (sql.startsWith('INSERT INTO machine_downtime')) state.down = {id:2,reason:values[2]};
    else if (sql.startsWith('UPDATE machine_downtime')) state.down = null;
    else assert.fail('Unexpected SQL: '+sql);
    return [{affectedRows:1}];
  }
  const original = {execute:pool.execute,getConnection:pool.getConnection};
  pool.execute = execute;
  pool.getConnection = async()=>({execute,beginTransaction:async()=>{},rollback:async()=>{},commit:async()=>{},release:()=>{}});
  const app = express();
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    const account = req.get('Test-Account');
    req.user = account==='owner'?owner:account==='outside'?{...owner,org_id:2}:null;
    res.page = (_,html)=>res.send(html);
    next();
  });
  registerMachineSupport(app,{origin,privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.user && req.body?.csrf===req.user.csrf?next():res.sendStatus(403),
    limit:async key=>!state.block || !key.startsWith(state.block),
    notify:async(orderId)=>state.emails.push(orderId)});
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const publicUrl = '/machine-support/'+code;
  const privateUrl = '/workspace/assets/17/support';
  const call = (path,{account,body,requestOrigin=origin}={})=>fetch('http://127.0.0.1:'+server.address().port+path,{
    method:body?'POST':'GET',redirect:'manual',headers:{Origin:requestOrigin,...(account?{'Test-Account':account}:{})},
    body:body && new URLSearchParams(body),
  });
  const report = {kind:'refund',submission,details:'Payment accepted without a cycle',email:'guest@example.com'};
  const downtime = (action,extra)=>call(privateUrl+'/downtime',{account:'owner',body:{action,csrf:owner.csrf,...extra}});
  try {
    const page = await call(publicUrl);
    assert.equal(page.status,200);
    assert.equal(page.headers.get('x-robots-tag'),'noindex');
    assert.match(await page.text(),/Washer &lt;4&gt;/);
    assert.equal((await call('/machine-support/'+'f'.repeat(64))).status,404);
    assert.equal((await call(publicUrl,{body:report,requestOrigin:'https://elsewhere.example'})).status,403);
    state.block = 'machine-support:read:';
    assert.equal((await call(publicUrl)).status,429);
    state.block = 'machine-support:submit:';
    const limited = await call(publicUrl,{body:report});
    assert.equal(limited.status,429);
    assert.equal(limited.headers.get('retry-after'),'900');
    state.block = null;
    assert.equal((await call(publicUrl,{body:{...report,email:''}})).status,422);
    const received = await call(publicUrl,{body:report});
    assert.equal(received.status,303);
    assert.match(await (await call(received.headers.get('location'))).text(),/Report received/);
    assert.equal((await call(publicUrl,{body:report})).status,303);
    assert.deepEqual(state.orders,[[17,'Customer refund request']]);
    assert.deepEqual(state.report,[57,17,submission,'refund',report.details,report.email]);
    assert.equal((await serviceHistory(1))[0].note,report.details);
    assert.deepEqual(state.outbox,[57]);
    assert.deepEqual(state.emails,[57]);
    assert.equal(state.down,null);
    assert.equal((await call(privateUrl+'/qr.png')).status,401);
    assert.equal((await call(privateUrl+'/qr.png',{account:'outside'})).status,404);
    const png = await call(privateUrl+'/qr.png?download=1',{account:'owner'});
    assert.equal(png.status,200);
    assert.equal(png.headers.get('content-type'),'image/png');
    assert.match(png.headers.get('content-disposition'),/machine-17-support\.png/);
    assert.equal(Buffer.from(await png.arrayBuffer()).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal((await downtime('start',{reason:'Drain jam'})).status,303);
    assert.equal((await downtime('start',{reason:'Repeat'})).status,409);
    assert.equal(state.down.reason,'Drain jam');
    assert.equal((await downtime('end')).status,303);
    assert.equal((await downtime('end')).status,409);
  } finally {
    Object.assign(pool,original);
    await new Promise(resolve=>server.close(resolve));
  }
});
