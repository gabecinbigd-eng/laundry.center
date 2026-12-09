import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { providers } from '../scripts/payment-research-data.mjs';
import { comparePlan, day, feeKinds, parseScenario, rankedPlans, scenarioFields, topics } from '../payment-research.mjs';
import { registerPaymentResearch } from '../payment-research-routes.mjs';

const date = '2026-12-09';
const entered = {date,channel:'unattended',card:'credit',
  ...Object.fromEntries(Object.entries(scenarioFields).map(([key,[,value]])=>[key,value]))};
const scenario = parseScenario(entered);
const plan = {name:'Example wholesale',basis:'contract',observed_on:date};
const rateAmounts = {processing_percent:2,processing_fixed:0.04,monthly_minimum:700,
  terminal_monthly:2,hardware:180,authorization:0.01,refund:1,dispute:10,minimum_transaction:1};
const fees = Object.keys(feeKinds).filter(key=>key!=='termination').map(kind=>({
  kind,amount:rateAmounts[kind]??0,effective_from:date,observed_on:date
}));
const agreement = {status:'executed',payout_basis:'volume_percent',payout_rate:0.20,effective_from:date,observed_on:date};

test('merchant total includes monthly minimums, amortized hardware and fee-triggering events',()=>{
  const row=comparePlan(plan,fees,[agreement],scenario);
  assert.equal(row.cost,905);
  assert.equal(row.payout,40);
  assert.deepEqual(row.gaps,[]);
  const second={...row,plan:{...plan,name:'Second plan'},payout:50};
  assert.deepEqual(rankedPlans([row,second,{...row,cost:900,payout:null}]),[second,row]);
});

test('undated, missing, overlapping and out-of-window evidence cannot establish a ranking',()=>{
  for (const rates of [fees.slice(1),[...fees,fees[0]],
    [{...fees[0],effective_from:null},...fees.slice(1)],
    [{...fees[0],observed_on:'2026-12-10'},...fees.slice(1)],
    [{...fees[0],effective_to:'2026-12-08'},...fees.slice(1)],
    fees.map(f=>f.kind==='minimum_transaction'?{...f,amount:5}:f)]) {
    const row=comparePlan(plan,rates,[agreement],scenario);
    assert.equal(row.cost,null);
    assert.ok(row.gaps.length);
    assert.deepEqual(rankedPlans([row]),[]);
  }
  for (const terms of [[],[{...agreement,status:'proposed'}],[agreement,agreement],
    [{...agreement,payout_basis:'margin_percent'}]]) {
    assert.equal(comparePlan(plan,fees,terms,scenario).payout,null);
  }
  const benchmark=comparePlan({...plan,basis:'public'},fees,[],scenario);
  assert.equal(benchmark.subtotal,905);
  assert.equal(benchmark.cost,null);
  assert.equal(benchmark.payout,null);
  assert.equal(day('2026-02-29'),null);
  assert.equal(parseScenario({...entered,terminals:'0'}),null);
  assert.equal(parseScenario({...entered,smallest:'5'}),null);
});

test('all seeded provider findings, fees and hardware cite a provider-specific source',()=>{
  assert.equal(providers.length,16);
  assert.deepEqual(providers.slice(0,4).map(p=>p.slug),['payroc','nmi','finco','wevend']);
  for (const p of providers) {
    assert.match(p.contact[0],/^https:\/\//);
    for (const [topic,[key]] of Object.entries(p.findings)) {
      assert.ok(topics[topic],topic);
      assert.ok(p.sources[key],p.name);
    }
    for (const [,, ,key,rates] of p.plans??[]) for (const [kind,amount,source=key] of rates) {
      assert.ok(p.sources[source],p.name);
      assert.ok(feeKinds[kind]);
      assert.ok(amount>=0);
    }
    for (const [,key] of p.hardware??[]) assert.ok(p.sources[key],p.name);
    assert.equal(p.agreements,undefined);
  }
});

test('admin routes restrict evidence, protect writes and persist follow-up state',async()=>{
  const origin='https://laundrocat.example';
  const record={id:1,name:'Partner <test>',stage:'research',priority:1,corporate_info:'Example',website:origin};
  const writes=[];
  const app=express();
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    const role=req.get('Test-Role');
    req.user=role?{is_admin:role==='admin',csrf:'token'}:null;
    res.page=(_,html)=>res.send(html);
    next();
  });
  registerPaymentResearch(app,{origin,
    privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.user?.csrf && req.body?.csrf===req.user.csrf?next():res.sendStatus(403),
    read:async sql=>sql.includes('FROM payment_providers')?[record]:[],
    transact:async work=>work({async execute(sql,args){
      writes.push({sql,args});
      return [{affectedRows:1}];
    }})
  });
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const call=(path,role,body,source=origin)=>fetch('http://127.0.0.1:'+server.address().port+'/catalog/payments'+path,{
    redirect:'manual',method:body?'POST':'GET',
    headers:{Origin:source,...(role?{'Test-Role':role}:{})},body:body?new URLSearchParams(body):undefined
  });
  try {
    assert.equal((await call('')).status,401);
    assert.equal((await call('/1','owner')).status,403);
    assert.equal((await call('/1/queue','owner',{csrf:'token'})).status,403);
    assert.equal((await call('/1/queue','admin',{csrf:'wrong'})).status,403);
    assert.equal((await call('/1/queue','admin',{csrf:'token'},'https://wrong.example')).status,403);
    assert.match(await (await call('','admin')).text(),/No plan currently qualifies/);
    assert.match(await (await call('/1','admin')).text(),/Partner &lt;test&gt;/);
    assert.equal((await call('/1/source','admin',{csrf:'token',title:'Bad',url:'javascript:alert(1)',observed_on:date})).status,422);
    assert.equal((await call('/1/queue','admin',{csrf:'token',topic:'sandbox',status:'awaiting',next_review:date,notes:'Await credentials'})).status,303);
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0].args,[1,'sandbox','awaiting',date,'Await credentials']);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});
