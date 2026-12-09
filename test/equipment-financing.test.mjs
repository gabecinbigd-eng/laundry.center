import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { pool } from '../db.mjs';
import { registerEquipmentFinancing } from '../equipment-financing-routes.mjs';
import { financeScenario, linkLoanQuote, readLoanFee, readScenario, readTransition, recordLoanStage } from '../equipment-financing.mjs';
import { equipmentFinancingPdf } from '../equipment-financing-pdf.mjs';

const inputs={equipment:'24000',down:'4000',months:'60',rate:'',revenue:'1100',operating:'300'};
const owner={id:1,org_id:5};
const admin={id:2,org_id:10,is_admin:1};

test('calculator keeps an unknown rate blank and amortizes explicitly quoted rates',()=>{
  const assumed=readScenario(inputs);
  assert.equal(assumed.rate,null);
  const blank=financeScenario(assumed);
  assert.equal(blank.payment,null);
  assert.equal(blank.principal,2000000);
  assert.equal(blank.margin,80000);
  assert.equal(blank.payback,30);
  const free=financeScenario(readScenario({...inputs,rate:'0'}));
  assert.equal(Math.round(free.payment),33333);
  assert.equal(free.totalInterest,0);
  const quoted=financeScenario(readScenario({...inputs,rate:'6'}));
  assert.equal(Math.round(quoted.payment),38666);
  assert.equal(Math.round(quoted.afterDebt),41334);
  assert.equal(readScenario({...inputs,down:'24001'}),null);
  assert.equal(readScenario({...inputs,months:'1.5'}),null);
  assert.equal(financeScenario(readScenario({...inputs,revenue:'300'})).payback,null);
});

test('loan transition requires evidence for external steps and never treats a demo as a real purchase order',()=>{
  const loan={stage:'approved',supplier_quote_id:9};
  assert.throws(()=>readTransition(loan,{stage:'funded',reference:'BANK-1'},{status:'quoted'}),/stage changed/);
  assert.throws(()=>readTransition(loan,{stage:'ordered',reference:'SIM-123'},{status:'quoted'}),/sandbox/);
  assert.throws(()=>readTransition(loan,{stage:'ordered',reference:'PO-100'},{status:'requested'}),/must be quoted/);
  assert.equal(readTransition(loan,{stage:'ordered',reference:'PO-100'},{status:'quoted'}).reference,'PO-100');
  assert.throws(()=>readTransition({stage:'ordered'},{stage:'delivered'}),/reference/);
});

test('quote linkage and stages respect tenant boundaries and operator roles', async()=>{
  const loan={id:1,org_id:5,stage:'draft',supplier_quote_id:null};
  const events=[];
  const run=fn=>fn({async execute(sql,values){
    if (sql.startsWith('SELECT * FROM equipment_loans')) return [[...(values.length===1 || values[1]===loan.org_id?[loan]:[])]];
    if (sql.startsWith('SELECT id FROM supplier_quote_requests')) return [[...(values[0]===9 && values[1]===5?[{id:9}]:[])]];
    if (sql.startsWith('SELECT status FROM supplier_quote_requests')) return [[{status:'quoted'}]];
    if (sql.startsWith('UPDATE equipment_loans SET supplier_quote_id')) { loan.supplier_quote_id=values[0];return [{}]; }
    if (sql.startsWith('UPDATE equipment_loans SET stage')) {loan.stage=values[0];return [{}];}
    if (sql.startsWith('INSERT INTO equipment_loan_events')) {events.push(values.slice(2,4));return [{}];}
    assert.fail(sql);
  }});
  assert.equal(await linkLoanQuote({...owner,org_id:99},1,'9',run),false);
  await assert.rejects(linkLoanQuote(owner,1,'90',run),/from this workspace/);
  assert.equal(await linkLoanQuote(owner,1,'9',run),true);
  assert.equal(await recordLoanStage(owner,1,{stage:'submitted',reference:'APPLICATION-12'},run),true);
  await assert.rejects(recordLoanStage(owner,1,{stage:'approved'},run),/operator/);
  await recordLoanStage(admin,1,{stage:'approved'},run);
  await recordLoanStage(admin,1,{stage:'ordered',reference:'PO-401'},run);
  await assert.rejects(linkLoanQuote(admin,1,'',run),/locked/);
  await recordLoanStage(admin,1,{stage:'delivered',reference:'BOL-701'},run);
  await recordLoanStage(admin,1,{stage:'funded',reference:'BANK-32'},run);
  assert.deepEqual(events,[['submitted','APPLICATION-12'],['approved',null],['ordered','PO-401'],['delivered','BOL-701'],['funded','BANK-32']]);
});

test('fee records use exact cents and paid fees require reconciliation evidence',()=>{
  const fee={kind:'referral',payer:'lender',amount:'275.25',status:'paid'};
  assert.equal(readLoanFee(fee),null);
  assert.deepEqual(readLoanFee({...fee,reference:'Partner reconciliation #4'}),{
    kind:'referral',payer:'lender',amount:27525,status:'paid',reference:'Partner reconciliation #4',
  });
});

test('generates a downloadable PDF packet with an unknown rate and no saved valuation', async()=>{
  const pdf=equipmentFinancingPdf({
    loan:{id:8,title:'Equipment purchase',stage:'draft',currency:'USD',scenario:readScenario(inputs)},
    lender:{name:'Example'},location:{name:'Main Street Laundry',services:['self_service']},fleet:[],valuation:null,
  });
  const parts=[];
  pdf.on('data',chunk=>parts.push(chunk));
  const end=once(pdf,'end');
  pdf.end();
  await end;
  const output=Buffer.concat(parts).toString('latin1');
  assert.match(output,/^%PDF/);
  assert.match(output,/\/Count 2\b/);
});

test('the calculator and private PDF routes operate with location, fleet and lender data',async()=>{
  const orig=pool.execute;
  const location={id:17,org_id:5,name:'Harbor Laundry',finance_currency:'USD',services:'[]',amenities:'[]'};
  const loan={id:8,location_id:17,lender_id:3,org_id:5,title:'Washer replacement',stage:'draft',currency:'USD',scenario:readScenario(inputs)};
  pool.execute=async(sql,args)=>{
    if (sql.startsWith('SELECT id,name,finance_currency')) return [[location]];
    if (sql.startsWith('SELECT * FROM equipment_loans')) return [[...(args.length===1 || args[1]===5?[loan]:[])]];
    if (sql.startsWith('SELECT * FROM locations')) return [[location]];
    if (sql.startsWith('SELECT name FROM financing_partners')) return [[{name:'Equipment lender'}]];
    if (sql.startsWith('SELECT name FROM organizations')) return [[{name:'Harbor Laundry LLC'}]];
    if (sql.startsWith('SELECT scenario FROM location_valuations')) return [[]];
    if (sql.startsWith('SELECT a.id,a.name')) return [[{id:1,name:'Washer 1',serial_number:'TEST-SERIAL',uptime_window_seconds:10,downtime_seconds:0}]];
    assert.fail('Unexpected query');
  };
  const app=express();
  const origin='https://laundrocat.example';
  const users={owner:{id:1,org_id:5,role:'owner',paid_workspace:1,csrf:'csrf'},
    outside:{id:4,org_id:6,role:'owner',paid_workspace:1,csrf:'csrf'},staff:{id:5,org_id:5,role:'staff',paid_workspace:1,csrf:'csrf'}};
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{req.user=users[req.get('Test-Role')];res.page=(_,html)=>res.send(html);next();});
  registerEquipmentFinancing(app,{origin,privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.user?.csrf && req.body?.csrf===req.user.csrf?next():res.sendStatus(403)});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  const request=(path,role,body)=>fetch(url+path,{method:body?'POST':'GET',headers:{Origin:origin,'Test-Role':role},
    body:body?new URLSearchParams(body):undefined,redirect:'manual'});
  try {
    const prefix='/workspace/equipment-financing';
    assert.equal((await request(prefix+'/calculator','staff')).status,403);
    const estimate=await request(prefix+'/calculator','owner',{...inputs,csrf:'csrf',location:'17'});
    assert.equal(estimate.status,200);
    assert.match(await estimate.text(),/Monthly payment<\/dt><dd>Not available/);
    assert.equal((await request(prefix+'/8/packet.pdf','outside')).status,404);
    const packet=await request(prefix+'/8/packet.pdf','owner');
    assert.match(packet.headers.get('content-disposition'),/equipment-financing-8\.pdf/);
    assert.equal(Buffer.from(await packet.arrayBuffer()).subarray(0,4).toString(),'%PDF');
    assert.equal((await request('/catalog/equipment-financing','owner')).status,403);
  } finally {
    pool.execute=orig;
    await new Promise(resolve=>server.close(resolve));
  }
});
