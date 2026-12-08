import assert from 'node:assert/strict';
import test from 'node:test';
import { comparisonRow,destination,fixtureAdapter,sandboxFixture,submitSandboxOrder } from '../dropship.mjs';

const now=Date.parse('2026-12-08T12:00:00Z');
const dest={postal:'75860',quantity:1,service:'pallet',accessorials:'100'};
const current={id:4,checked_at:'2026-12-08 11:00:00',stock_qty:3,customer_price:'130.25',dealer_cost:'90.11',reference_price:'200.00',
  reference_url:'https://example.test/source',supplier_sku:'PRIVATE',vendor_name:'PRIVATE CO',customer_name:'Parts Supplier',
  warehouse_id:3,latitude:'32.1',longitude:'-96.31',handling_days:0,service:'pallet',enabled:1,product_enabled:1,part_published:1};
const quote={warehouse_id:3,postal_code:'75860',service:'pallet',accessorials:'100',quantity:1,
  freight:'30.00',arrival_from:'2026-12-09',arrival_to:'2026-12-12',checked_at:'2026-12-08 11:00:00',expires_at:'2026-12-08 20:00:00'};

test('comparison separates customer price from references and blocks stale or mismatched freight',()=>{
  const make=(row,shipping=quote,admin=false)=>comparisonRow(row,dest,shipping,{latitude:31.62,longitude:-96.25},{confirmed:true},admin,now);
  const ready=make(current);
  assert.equal(ready.total,16025);assert.equal(ready.canCart,true);assert.ok(ready.distance>0);
  assert.doesNotMatch(JSON.stringify(ready),/PRIVATE|90.11|example.test/);
  assert.equal(make({...current,checked_at:'2026-12-07 05:00:00'}).stock,'Unknown');
  const wrong=make(current,{...quote,warehouse_id:8});
  assert.equal(wrong.total,null);assert.equal(wrong.canCart,false);
  assert.equal(make(current,{...quote,expires_at:'2026-12-08 11:30:00'}).shipping,null);
  const pilot=make({...current,enabled:0,checked_at:null,warehouse_id:null,customer_name:null},null,true);
  assert.equal(pilot.reference,20000);assert.equal(pilot.price,null);assert.equal(pilot.arrival,null);
  assert.throws(()=>destination({postal:'75860',quantity:'1',service:'pallet',liftgate:'1',dock:'1'}),/dock/);
});
test('sandbox revalidation and idempotency block changed quotes and duplicate vendor submissions',async()=>{
  let row,submits=0;
  const store={
    reserve:async({vendorId,hash})=>{
      if(row) return {...row,created:false};
      row={id:1,vendor_id:vendorId,request_hash:hash,status:'submitting'};
      return {...row,created:true};
    },
    state:async(_id,status,reference)=>Object.assign(row,{status,reference}),
  };
  const source=fixtureAdapter();
  const adapter={...source,submit:async(...args)=>{submits++;return source.submit(...args);}};
  const request={vendorId:5,requestKey:'a'.repeat(64),snapshot:sandboxFixture};
  const results=await Promise.all([submitSandboxOrder(request,adapter,store),submitSandboxOrder(request,adapter,store)]);
  assert.equal(results[0].status,'acknowledged');assert.equal(submits,1);
  assert.equal((await submitSandboxOrder(request,adapter,store)).status,'acknowledged');assert.equal(submits,1);
  await assert.rejects(submitSandboxOrder({...request,snapshot:{...sandboxFixture,quantity:2}},adapter,store),/different details/);
  row=undefined;
  const changed={...adapter,revalidate:async()=>({...sandboxFixture,freight:9999})};
  assert.equal((await submitSandboxOrder(request,changed,store)).status,'needs_reconcile');assert.equal(submits,1);
  await assert.rejects(submitSandboxOrder(request,{...adapter,environment:'production'},store),/Only sandbox/);
});
