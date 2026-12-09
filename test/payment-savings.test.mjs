import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import express from 'express';
import { activities, assumptions, benchmark, currentAndProposal, readScenario } from '../public/payment-savings-model.mjs';
import { openStatement, parseLead, publicBenchmarks, registerPaymentSavings, sealStatement } from '../payment-savings-routes.mjs';

const defaults={...Object.fromEntries(Object.entries(assumptions).map(([key,[,value]])=>[key,value])),
  activity:'laundry',basis:'ticket'};
const lead={name:'Customer',email:'customer@example.com',business:'Laundry',locations:'1',machines:'20',sales:'20000',
  processor:'Example processor',consent:'yes',activity:'laundry',submission:'a'.repeat(64)};
const sample=Buffer.from('%PDF-1.7\nprivate merchant statement\n%%EOF\n');
const key=Buffer.alloc(32,19);

test('monthly fees, conversion, TCO and LaundroCat economics reconcile across locations',()=>{
  const scenario=readScenario({...defaults,locations:2,currentGateway:5,manual:true,economics:true,
    proposedPercent:2,proposedFixed:0.04,markupPercent:.25,markupFixed:.01,hardware:100,installation:250,termination:300,
    retained:50,servicing:12,proposedTerminal:1});
  const {current,proposal}=currentAndProposal(scenario);
  assert.equal(current.monthly,1350);
  assert.equal(current.effective,6.75);
  assert.equal(proposal.monthly,720);
  assert.equal(proposal.annual,8640);
  assert.equal(proposal.investment,2800);
  assert.equal(proposal.monthlySavings,630);
  assert.equal(proposal.annualSavings,7560);
  assert.equal(proposal.payback,4.44);
  assert.equal(proposal.tco3,28720);
  assert.equal(proposal.tco5,46000);
  assert.equal(proposal.revenue,50);
  assert.equal(proposal.contribution,38);
  assert.equal(proposal.marginPercent,76);
  assert.equal(currentAndProposal(readScenario(defaults)).proposal,null);
  assert.equal(currentAndProposal(readScenario({...defaults,manual:true,proposedPercent:10})).proposal.payback,null);
  for (const activity of Object.keys(activities)) assert.ok(readScenario({...defaults,activity}));
});

test('ticket distributions use count weights and fee overrides, and require consistent totals',()=>{
  const entered={...defaults,sales:5000,distributed:true,mix:[
    {card:'credit',share:50,ticket:2,currentPercent:'1',currentFixed:'0'},
    {card:'debit',share:30,ticket:5},
    {card:'commercial',share:20,ticket:12.5}
  ]};
  const s=readScenario(entered);
  assert.equal(s.count,1000);
  assert.deepEqual(s.mix.map(row=>row.volume),[1000,1500,2500]);
  assert.equal(currentAndProposal(s).current.monthly,340);
  assert.equal(readScenario({...entered,basis:'count',count:999}),null);
  assert.ok(readScenario({...entered,basis:'count',count:1000}));
  assert.equal(readScenario({...entered,mix:entered.mix.slice(0,2)}),null);
  assert.equal(readScenario({...entered,sales:0}),null);
});

test('published reference uses only matched card volume and never turns missing rates into savings',async()=>{
  const rates=await publicBenchmarks(async(sql,params)=>{
    assert.match(sql,/p\.basis='public'/);
    assert.match(sql,/f\.effective_to>=\?/);
    assert.equal(params.length,4);
    return [{id:1,name:'Public plan',channel:'unattended',card_class:'credit',provider:'Vendor',
      kind:'processing_percent',amount:'3.4900',url:'https://provider.example/rates',observed_on:'2026-12-09'}];
  });
  const s=readScenario({...defaults,distributed:true,mix:[{card:'credit',share:50,ticket:2},{card:'debit',share:50,ticket:6}]});
  const row=benchmark(s,rates[0]);
  assert.equal(row.coverage,50);
  assert.equal(row.subtotal,174.5);
  assert.equal(row.comparison,null);
  assert.ok(row.gaps.includes('Rates do not cover the full card mix'));
  assert.equal(benchmark({...s,activity:'delivery'},rates[0]),null);
});

test('rate lead requires consent and authenticated encryption binds a statement to its lead',()=>{
  assert.ok(parseLead(lead));
  assert.equal(parseLead({...lead,consent:''}),null);
  assert.equal(parseLead({...lead,locations:'0'}),null);
  const {encrypted,iv,tag}=sealStatement(sample,6,key);
  assert.notDeepEqual(encrypted,sample);
  const row={lead_id:6,encrypted_file:encrypted,iv,tag};
  assert.deepEqual(openStatement(row,key),sample);
  assert.throws(()=>openStatement({...row,lead_id:7},key));
});

test('public embed and PDF work and statement storage and review stay private',async()=>{
  const origin='https://laundrocat.example';
  const writes=[];
  let stored;
  const app=express();
  app.use(express.json({limit:'24kb'}));
  app.use((req,res,next)=>{
    const role=req.get('Test-Role');
    req.user=role?{is_admin:role==='admin',csrf:'token'}:null;
    res.page=(_,html)=>res.send(html);
    next();
  });
  registerPaymentSavings(app,{origin,key:()=>key,limit:async()=>true,
    privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.user?.csrf===req.body?.csrf?next():res.sendStatus(403),
    read:async sql=>sql.includes('s.encrypted_file')&&stored?[stored]:[],
    transact:async work=>work({async execute(sql,args){
      writes.push(args);
      if (sql.includes('INSERT INTO payment_savings_statements')) {
        const [lead_id,encrypted_file,iv,tag]=args;
        stored={lead_id,encrypted_file,iv,tag};
      }
      return [{affectedRows:1,insertId:4}];
    }})
  });
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const call=(path,{method='GET',body,role,source=origin,json=false}={})=>fetch('http://127.0.0.1:'+server.address().port+path,{
    redirect:'manual',method,headers:{Origin:source,...(role?{'Test-Role':role}:{}),...(json?{'Content-Type':'application/json'}:{})},
    body:json?JSON.stringify(body):body
  });
  try {
    const publicPage=await call('/payment-savings');
    assert.match(await publicPage.text(),/Embed this calculator/);
    const embedded=await call('/payment-savings/embed');
    assert.match(embedded.headers.get('content-security-policy'),/frame-ancestors https: http:/);
    assert.match(embedded.headers.get('content-security-policy'),/form-action 'none'/);
    assert.match(await embedded.text(),/target="_blank"/);
    const pdf=await call('/payment-savings/proposal',{method:'POST',json:true,body:defaults});
    assert.match(pdf.headers.get('content-disposition'),/laundrocat-payment-estimate\.pdf/);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,4).toString(),'%PDF');
    const body=new FormData();
    for (const [field,value] of Object.entries(lead)) body.set(field,value);
    body.set('statement',new Blob([sample],{type:'application/pdf'}),'sensitive-name.pdf');
    assert.equal((await call('/payment-savings/request',{method:'POST',body,source:'https://other.example'})).status,403);
    assert.equal((await call('/payment-savings/request',{method:'POST',body})).status,303);
    assert.equal(writes.length,2);
    assert.notDeepEqual(stored.encrypted_file,sample);
    assert.equal((await call('/catalog/payments/requests/4/statement')).status,401);
    assert.equal((await call('/catalog/payments/requests/4/statement',{role:'owner'})).status,403);
    const statement=await call('/catalog/payments/requests/4/statement',{role:'admin'});
    assert.match(statement.headers.get('content-disposition'),/merchant-statement\.pdf/);
    assert.deepEqual(Buffer.from(await statement.arrayBuffer()),sample);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});
