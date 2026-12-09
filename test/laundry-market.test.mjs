import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import test from 'node:test';
import {quoteEconomics, readMarketRequest, bagTransition, acceptMarketQuote, marketListings, marketListing, submitMarketRequest} from '../laundry-market.mjs';
import {bagBarcode} from '../laundry-barcode.mjs';
import {doordashSandboxAdapter, manualDelivery} from '../laundry-delivery.mjs';
import {pool} from '../db.mjs';
import {handleMcp} from '../mcp.mjs';
import {registerLaundryMarket} from '../laundry-market-routes.mjs';

const request={customer:'Taylor',email:'taylor@example.com',business:'Example Hotel',segment:'hotel',template:'7',units:'18.5',
  fulfillment:'both',phone:'555-0100',address:'Example address',pickup_date:'2099-01-01',delivery_date:'2099-01-03',
  delivery_consent:'yes',ordinary_laundry:'yes',submission:'a'.repeat(64)};
const record={id:2,slug:'example-laundry',location_id:4,name:'Example Laundry',description:'Commercial laundry in Dallas',
  city:'Dallas',region:'TX',postal_code:'75001',coverage:'Dallas and nearby ZIP codes',equipment:'60-pound washers',
  capacity_lb:800,available_lb:450,turnaround_hours:24,service_types:'Wash and fold',contracts:1};
const template={id:7,name:'Wash and fold',kind:'wash_fold',unit_minor:190,minimum_minor:1200,pickup_minor:200,delivery_minor:300};

test('quote economics separate collected tax, merchant revenue, commission and delivery costs',()=>{
  assert.deepEqual(quoteEconomics({service:10000,delivery:2000,processing:4500,expense:1200,bps:500,tax:900}),
    {service:10000,delivery:2000,processing:4500,expense:1200,bps:500,tax:900,commission:500,
      subtotal:12000,merchant:11500,contribution:5800,margin:5800/12000*100,total:12900});
  assert.throws(()=>quoteEconomics({service:100,delivery:0,processing:0,expense:0,bps:10001}),/valid costs/);
});

test('intake requires ordinary laundry, contact and consent for delivery',()=>{
  assert.equal(readMarketRequest(request,'wash_fold').units,1850);
  assert.equal(readMarketRequest({...request,delivery_consent:''},'wash_fold'),null);
  assert.equal(readMarketRequest({...request,ordinary_laundry:''},'wash_fold'),null);
  assert.equal(readMarketRequest({...request,delivery_date:'2098-01-01'},'wash_fold'),null);
  assert.equal(readMarketRequest({...request,fulfillment:'dropoff'},'wash_fold').address,'');
  assert.equal(readMarketRequest(request,'dry_cleaning'),null);
});

test('same request token dedupes within a provider and transfers no contact fields to the public listing',async()=>{
  let saved;
  const fake=async work=>work({async execute(sql,args){
    if (sql.includes('SELECT p.*')) return [[{...record,org_id:3}]];
    if (sql.includes('SELECT t.kind')) return [[template]];
    if (sql.includes('SELECT access_code')) return [saved?[saved]:[]];
    if (sql.includes('INSERT INTO laundry_market_requests')) {
      saved={access_code:args[5],org:args[2]};
      return [{insertId:5}];
    }
    throw new Error('Unexpected SQL '+sql);
  }});
  const actor={org:9,user:1,source:'outsourcing'};
  const initial=await submitMarketRequest(record.slug,request,actor,fake);
  assert.equal(await submitMarketRequest(record.slug,request,actor,fake),initial);
  assert.equal(saved.org,9);
  await assert.rejects(submitMarketRequest(record.slug,request,{...actor,org:3},fake),/different laundry operator/);
  const reads=[];
  const read=async(sql,args)=>{reads.push({sql,args});return sql.includes('FROM service_templates')?[template]:[record];};
  assert.equal((await marketListing(record.slug,read)).templates[0].id,7);
  await marketListings('50%_',read);
  assert.match(reads[0].sql,/insurance_until>=\?/);
  assert.doesNotMatch(reads[0].sql,/insurance_reference|customer_email/);
  assert.equal(reads.at(-1).args[1],'%50!%!_%');
});

test('custody requires the correct handoffs and barcode labels contain only opaque codes',()=>{
  const pickup={pickup:true,delivery:true,stage:'booked'};
  assert.equal(bagTransition('tagged','received',pickup),false);
  assert.equal(bagTransition('tagged','collected',pickup),true);
  assert.equal(bagTransition('collected','received',pickup),true);
  assert.equal(bagTransition('packed','delivered',{...pickup,stage:'packaged'}),false);
  assert.equal(bagTransition('outbound','delivered',{...pickup,stage:'packaged'}),true);
  assert.equal(bagTransition('processing','packed',{...pickup,stage:'inspection'}),true);
  const label=bagBarcode('a1'.repeat(12));
  assert.match(label,/width="638" height="142"/);
  assert.match(label,/a1a1a1a1a1a1a1a1a1a1a1a1/);
  assert.equal(bagBarcode('<script>'),null);
});

test('delivery adapters require a stable quote, enforce cancellation and keep provider requests sandbox-only',async()=>{
  assert.equal(doordashSandboxAdapter({environment:'production'}),null);
  assert.throws(()=>manualDelivery.run('cancel',{state:'collected'}),/cannot be canceled/);
  assert.throws(()=>manualDelivery.run('proof',{}),/proof reference/);
  const calls=[];
  const adapter=doordashSandboxAdapter({environment:'sandbox',developerId:'dev',keyId:'key',secret:'dGVzdA',
    transport:async(url,options)=>{
      calls.push({url,options});
      return Response.json({external_delivery_id:'delivery_test',delivery_status:'quote',fee:805,currency:'USD'});
    }});
  const item={id:'delivery_test',pickupAddress:'Synthetic pickup',dropoffAddress:'Synthetic dropoff',pickupPhone:'5550100',dropoffPhone:'5550101'};
  assert.equal((await adapter.run('availability',item)).available,true);
  await adapter.run('schedule',item);
  await adapter.run('track',item);
  await adapter.run('cancel',item);
  assert.equal(calls[0].url,'https://openapi.doordash.com/drive/v2/quotes');
  assert.match(calls[1].url,/quotes\/delivery_test\/accept$/);
  assert.equal(calls[2].options.method,'GET');
  assert.equal(calls[3].options.method,'PUT');
  assert.match(calls[0].options.headers.Authorization,/^Bearer /);
});

test('public listings and embed render and organization or role checks protect management',async()=>{
  const origin='https://laundrocat.example',app=express();
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    const role=req.get('Test-Role');
    req.user=role?{role,org_id:3,id:1,csrf:'test',location_ids:[4],account_status:'active',paid_workspace:1}:null;
    res.page=(_,html)=>res.send(html);
    next();
  });
  registerLaundryMarket(app,{origin,limit:async()=>true,
    read:async(sql)=>sql.includes('service_templates')?[template]:[record],
    privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.body?.csrf===req.user?.csrf?next():res.sendStatus(403)});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const call=(path,options={})=>fetch('http://127.0.0.1:'+server.address().port+path,options);
  try {
    const publicPage=await call('/laundry-services/example-laundry');
    assert.match(await publicPage.text(),/PostalAddress/);
    const embed=await call('/laundry-services/example-laundry/embed');
    assert.match(embed.headers.get('Content-Security-Policy'),/frame-ancestors https: http:/);
    assert.match(await embed.text(),/target="_blank"/);
    assert.equal((await call('/workspace/locations/4/marketplace')).status,401);
    assert.equal((await call('/workspace/locations/4/marketplace',{headers:{'Test-Role':'staff'}})).status,403);
    assert.equal((await call('/workspace/locations/5/marketplace',{headers:{'Test-Role':'manager'}})).status,404);
    assert.equal((await call('/laundry-services/example-laundry/request',{method:'POST',headers:{Origin:'https://other.example'},
      body:new URLSearchParams(request)})).status,403);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});

test('quote acceptance creates one linked order with frozen pricing and enforces booked capacity',async()=>{
  const profile={id:2,org_id:3,location_id:4,published:1,insurance_verified:1,insurance_until:'2099-12-31',available_lb:50};
  const priced=quoteEconomics({service:4000,delivery:500,processing:1000,expense:400,bps:0,tax:350});
  const row={id:6,profile_id:2,template_id:7,customer:'Customer',email:'customer@example.com',phone:'555-0100',
    fulfillment:'both',address:'Address',pickup_date:'2099-01-01',delivery_date:'2099-01-03',units:1850,notes:'',
    expires_on:'2099-01-01',pricing:JSON.stringify(priced),status:'quoted'};
  let booked=40,orders=0;
  const writes=[];
  const mutate=async work=>work({async execute(sql,params){
    if (sql.startsWith('SELECT profile_id FROM laundry_market_requests')) return [[{profile_id:2}]];
    if (sql.startsWith('SELECT * FROM laundry_market_profiles')) return [[profile]];
    if (sql.startsWith('SELECT r.*')) return [[row]];
    if (sql.startsWith('SELECT kind,active')) return [[{kind:'wash_fold',active:1}]];
    if (sql.includes('SUM(CEILING')) return [[{units:booked}]];
    if (sql.startsWith('SELECT services_code FROM locations')) return [[{services_code:null}]];
    if (sql.startsWith('SELECT id,tracking_code FROM service_orders')) return [[]];
    if (sql.startsWith('SELECT t.*')) return [[{...template,location_id:4,currency:'USD',cleaner_id:null,commission_bps:0}]];
    writes.push({sql,params});
    if (sql.startsWith('INSERT INTO laundry_market_orders')) orders++;
    if (sql.startsWith("UPDATE laundry_market_requests SET status='accepted'")) row.status='accepted';
    return [{insertId:9,affectedRows:1}];
  }});
  await assert.rejects(acceptMarketQuote('b'.repeat(64),null,mutate),/available processing capacity/);
  assert.equal(orders,0);
  booked=10;
  await acceptMarketQuote('b'.repeat(64),null,mutate);
  await acceptMarketQuote('b'.repeat(64),null,mutate);
  assert.equal(orders,1);
  const service=writes.find(record=>record.sql.includes('marketplace_managed=1'));
  assert.deepEqual(service.params,[4850,1850,9,4]);
});

test('marketplace MCP credentials expose quote tools without granting catalog writes',async()=>{
  const execute=pool.execute;
  pool.execute=async sql=>{
    if (sql.includes('catalog_mcp_tokens')) return [[]];
    if (sql.includes('laundry_market_mcp_keys')) return [[{user:4,org:9,email:'owner@example.com',name:'Owner',business:'Example'}]];
    throw new Error('Unexpected SQL '+sql);
  };
  try {
    const call=async(method,params)=>{
      const req={method:'POST',headers:{authorization:'Bearer '+'a'.repeat(64)},get:()=>undefined,
        body:{jsonrpc:'2.0',id:1,method,params}};
      return handleMcp(req,{set(){return this;},json(value){return value;}},'https://laundrocat.example');
    };
    const list=await call('tools/list');
    assert.deepEqual(list.result.tools.map(t=>t.name),['find_laundry_services','get_laundry_listing','request_laundry_quote']);
    const denied=await call('tools/call',{name:'catalog_brands'});
    assert.equal(denied.error.code,-32602);
  } finally {
    pool.execute=execute;
  }
});
