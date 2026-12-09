import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import test from 'node:test';
import {digest} from '../auth.mjs';
import {pool} from '../db.mjs';
import {handleMcp} from '../mcp.mjs';
import {workspaceMcpTools} from '../workspace-mcp-tools.mjs';
import {mayUseWorkspaceKey, scopedMcpAccess, registerWorkspaceMcpAccess} from '../workspace-mcp-access.mjs';

const origin='https://laundrocat.example';
const key='b'.repeat(64);
const code='a'.repeat(64);
const invoiceId='3b147a12-1921-4505-a49d-13718dff0512';
const orderId='ebbe270b-f15c-4259-a2a5-d9fce992023c';
const paymentId='0c4d682f-f911-48cb-9982-1da9d77956fa';
const base={id:7,org_id:9,role:'owner',email:'owner@example.com',email_verified_at:'yes',account_status:'active',
  paid_workspace:1,location_ids:null,display_name:'Owner',business:'Laundry'};
const ws=(scope,form={})=>({workspace:{...base,...form,scope}});
const customer=(resource_kind,resource_id,approved_minor=null)=>({customer:{resource_kind,resource_id,approved_minor}});
const lookup=(tools,name)=>tools.find(t=>t.definition.name===name);

test('new tool scopes separate research, merchant operations, finance and one-record customer grants',()=>{
  const tools=workspaceMcpTools();
  const names=access=>tools.filter(t=>t.visible(access)).map(t=>t.definition.name);
  assert.equal(tools.length,13); // Existing find_laundry_services supplies the fourteenth tool.
  assert.ok(names(ws('research')).includes('request_merchant_quote'));
  assert.ok(!names(ws('research',{role:'accounting'})).includes('request_merchant_quote'));
  assert.ok(names(ws('operations',{role:'manager'})).includes('schedule_laundry_pickup'));
  assert.ok(!names(ws('operations')).includes('create_payment_link'));
  assert.ok(!names(ws('finance',{role:'accounting',location_ids:[1]})).includes('export_accounting_csv'));
  assert.ok(names(ws('finance',{role:'accounting'})).includes('export_accounting_csv'));
  assert.ok(!names(ws('finance',{role:'accounting'})).includes('create_payment_link'));
  assert.deepEqual(names(customer('quote','5',500)),['get_laundry_quote','create_laundry_order','track_laundry_order']);
  assert.deepEqual(names(customer('order','1')),['track_laundry_order']);
  assert.deepEqual(names(customer('invoice',orderId)),['get_customer_balance','create_payment_link','get_payment_status']);
  assert.equal(mayUseWorkspaceKey({...base,role:'staff'},'finance'),false);
  assert.equal(mayUseWorkspaceKey({...base,account_status:'inactive'},'operations'),false);
});

test('credential lookup rechecks verified role, paid access and current location grants',async()=>{
  const calls=[];
  const read=async(sql,params)=>{
    calls.push({sql,params});
    if (calls.length===1) return [{...base,location_scope:'selected',scope:'finance',role:'accounting'}];
    return [{location_id:8}];
  };
  const result=await scopedMcpAccess(key,read);
  assert.deepEqual(result.workspace.location_ids,[8]);
  assert.deepEqual(calls[0].params,[digest(key)]);
  assert.match(calls[0].sql,/expires_at>UTC_TIMESTAMP/);
  assert.equal(await scopedMcpAccess(key,async()=>[{...base,scope:'finance',paid_workspace:0}]),null);
  assert.equal(await scopedMcpAccess(key,async()=>[{...base,scope:'finance',role:'staff'}]),null);
});

test('booking uses only a private, exact one-time quote grant and hides internal merchant prices',async()=>{
  const calls=[];
  const tools=workspaceMcpTools({
    limit:async()=>true,
    read:async(sql,params)=>{
      assert.deepEqual(params[0],'7');
      if (sql.startsWith('SELECT access_code')) return [{access_code:code}];
      return [{id:4,request_id:7,public_code:code,location_id:5,org_id:99}];
    },
    readQuote:async()=>({id:7,status:'quoted',pricing:{service:400,delivery:100,tax:0,total:500,merchant:420,contribution:300}}),
    accept:async(...params)=>calls.push(params)
  });
  const grant=customer('quote','7',500);
  const quote=await lookup(tools,'get_laundry_quote').handler({},grant,origin);
  assert.deepEqual(quote.price,{currency:'USD',serviceMinor:400,deliveryMinor:100,taxMinor:0,totalMinor:500});
  assert.equal(lookup(tools,'create_laundry_order').visible(customer('quote','7')),false);
  const booked=await lookup(tools,'create_laundry_order').handler({confirm:true},grant,origin);
  assert.equal(booked.orderId,4);
  assert.deepEqual(calls[0],[code,null,undefined,{id:'7',amount:500}]);
});

test('checkout rejects a mismatched customer invoice and uses the same sandbox reservation key on retry',async()=>{
  const events=[];
  const read=async(sql,params)=>{
    events.push({sql,params});
    if (params[0]!==orderId||params[1]!=='sandbox'||(params[2]&&params[2]!==invoiceId)) return [];
    return [{id:invoiceId,public_code:code,total_minor:1500,location_id:6}];
  };
  const captures=[];
  const makeMerchant=()=>({
    publicInvoiceCheckout:async(...args)=>{captures.push(args);return {payment:{id:paymentId,status:'reserved'}};},
    publicOrder:async()=>({payments:[{id:paymentId,status:'checkout',amount_minor:500,captured_minor:0,refunded_minor:0}]})
  });
  const tools=workspaceMcpTools({read,makeMerchant,limit:async()=>true});
  const checkout=lookup(tools,'create_payment_link');
  const input={invoice_id:invoiceId,amount_minor:500,authorize_checkout:true,request_key:'stable-operation-key'};
  await assert.rejects(checkout.handler(input,customer('invoice',invoiceId),origin),/unavailable/);
  const grant=customer('invoice',orderId);
  const one=await checkout.handler(input,grant,origin);
  assert.deepEqual(await checkout.handler(input,grant,origin),one);
  assert.deepEqual(captures[0],captures[1]);
  assert.equal(one.environment,'sandbox');
  assert.match(one.checkoutUrl,/\/pay\/invoice\//);
  await assert.rejects(lookup(tools,'get_payment_status').handler({...input,payment_id:invoiceId},grant,origin),/unavailable/);
  const state=await lookup(tools,'get_payment_status').handler({payment_id:paymentId},grant,origin);
  assert.equal(state.outstandingMinor,1500);
  assert.equal(state.payments[0].status,'checkout');
  assert.ok(events.every(event=>event.sql.includes('environment')));
});

test('merchant pickup cannot target an ungranted location and sync exports remain tenant-scoped',async()=>{
  const changed=[];
  const tools=workspaceMcpTools({limit:async()=>true,
    read:async(sql,args)=>{
      assert.match(sql,/p\.org_id/);
      assert.equal(args[1],9);
      return [{id:3,location_id:2,org_id:9,public_code:code}];
    },
    changeOrder:async(...args)=>changed.push(args),csv:async(org)=>({name:org+'.csv',content:'report'})
  });
  const pickup=lookup(tools,'schedule_laundry_pickup');
  const info={order_id:3,provider:'internal',driver_id:20,start:'2026-12-10T10:00',end:'2026-12-10T11:00',expense:'0',authorize_schedule:true};
  await assert.rejects(pickup.handler(info,ws('operations',{location_ids:[1]})),/unavailable/);
  const yes=await pickup.handler(info,ws('operations',{location_ids:[2]}));
  assert.equal(yes.status,'scheduled');
  assert.equal(changed[0][3].driver,'20');
  const file=lookup(tools,'export_accounting_csv');
  assert.equal(file.visible(ws('finance',{location_ids:[2]})),false);
  assert.equal((await file.handler({kind:'customers'},ws('finance'))).filename,'9.csv');
});

test('processor estimates expose missing fees without manufacturing savings',async()=>{
  const plans=[{provider:'Source vendor',name:'Card present',channel:'unattended',card_class:'credit',fees:[{kind:'processing_percent',amount:2.9}]}];
  const tools=workspaceMcpTools({readRates:async()=>plans});
  const comparison=await lookup(tools,'compare_payment_processors').handler({activity:'laundry'});
  assert.equal(comparison.plans[0].fees[0].unit,'percent');
  const result=await lookup(tools,'calculate_processing_savings').handler({
    activity:'laundry',basis:'ticket',sales:1000,locations:1,machines:5,ticket:4,currentPercent:3.2,currentFixed:0.1
  });
  assert.equal(result.transactionCount,250);
  assert.equal(result.publishedBenchmarks[0].comparison,null);
  assert.ok(result.publishedBenchmarks[0].gaps.length);
});

test('MCP discovery reveals only authorized tools and enforces denial on invocation',async()=>{
  const execute=pool.execute;
  pool.execute=async sql=>{
    if (sql.includes('catalog_mcp_tokens')||sql.includes('laundry_market_mcp_keys')) return [[]];
    if (sql.includes('workspace_mcp_keys')) return [[{...base,location_scope:'all',scope:'operations'}]];
    throw new Error('Unexpected SQL: '+sql);
  };
  const call=async(method,params)=>{
    const req={method:'POST',headers:{authorization:'Bearer '+key},get:()=>undefined,
      body:{jsonrpc:'2.0',id:1,method,params}};
    return handleMcp(req,{set(){return this;},json(value){return value;}},origin);
  };
  try {
    const result=await call('tools/list');
    const names=result.result.tools.map(t=>t.name);
    assert.ok(names.includes('find_laundry_services'));
    assert.ok(names.includes('schedule_laundry_pickup'));
    assert.ok(!names.includes('export_accounting_csv'));
    assert.ok(!names.includes('add_edit_brand'));
    const denied=await call('tools/call',{name:'export_accounting_csv',arguments:{kind:'customers'}});
    assert.equal(denied.error.code,-32602);
    const invalid=await call('tools/call',{name:'schedule_laundry_pickup',arguments:{order_id:1}});
    assert.match(invalid.error.message,/Invalid tool arguments/);
  } finally {
    pool.execute=execute;
  }
});

test('customer key issuance is same-origin and requires the private quote and explicit booking authorization',async()=>{
  const app=express(),writes=[];
  app.use(express.urlencoded({extended:false}));
  app.use((_req,res,next)=>{res.page=(_,html)=>res.send(html);next();});
  registerWorkspaceMcpAccess(app,{origin,limit:async()=>true,privatePage:(_req,res)=>res.sendStatus(401),
    protectedWrite:(_req,res)=>res.sendStatus(403),
    readQuote:async value=>value===code?{id:7,status:'quoted',expires_on:'2099-01-01',pricing:{total:500}}:null,
    mutate:async work=>work({execute:async(sql,args)=>writes.push({sql,args})})});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const post=(headers,data)=>fetch('http://127.0.0.1:'+server.address().port+'/mcp/customer-key/quote',{
    method:'POST',headers,body:new URLSearchParams(data)
  });
  try {
    assert.equal((await post({Origin:'https://other.example'},{code,book:'yes'})).status,403);
    assert.equal((await post({Origin:origin},{code:key,book:'yes'})).status,404);
    const issued=await post({Origin:origin},{code,book:'yes'});
    assert.match(issued.headers.get('cache-control'),/no-store/);
    assert.match(await issued.text(),/Authorized to accept this exact one-time quote/);
    assert.deepEqual(writes.at(-1).args.slice(1),['quote','7',500]);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});
