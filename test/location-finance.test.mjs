import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { pool } from '../db.mjs';
import { genericCsvConnector, minorUnits } from '../payment-connectors.mjs';
import { financePeriod, importPaymentRows, machinePerformance, readExpense, readFinanceSettings,
  replacementCandidates, weekdayPerformance } from '../location-finance.mjs';
import { registerLocationFinance } from '../location-finance-routes.mjs';

const loc = {id:17,org_id:3,name:'Main Street',finance_currency:'USD',floor_area_sqft:'500.00',services:'[]',amenities:'[]'};
const settings = {id:'Ref',date:'Date',amount:'Amount',machine:'Reader',turns:'Turns',currency:'Currency',delimiter:'comma',unit:'major'};
const fixture = '\ufeffRef,Date,Amount,Reader,Turns,Currency\r\n"AUTH, 1",2026-11-24,12.05,R1,2,USD\r\nrefund-1,2026-11-25,-2.99,R1,0,USD\r\nretail,2026-11-26,5,,0,USD';
const normalized = ()=>genericCsvConnector.normalize(Buffer.from(fixture),settings,'USD');

test('generic mapper handles a BOM, quoted IDs, refunds, store-level revenue and exact decimal amounts', ()=>{
  assert.deepEqual(normalized().map(row=>[row.externalId,row.date,row.amount,row.machine,row.turns,row.line]),[
    ['AUTH, 1','2026-11-24',1205,'R1',2,2],['refund-1','2026-11-25',-299,'R1',0,3],['retail','2026-11-26',500,'',0,4],
  ]);
  assert.equal(minorUnits('0.29'),29);
  assert.equal(minorUnits('-105','minor'),-105);
  const tsv = Buffer.from('Ref\tDate\tAmount\tReader\n1\t2026-11-24 07:45:00\t325\tR3');
  assert.equal(genericCsvConnector.normalize(tsv,{...settings,currency:'',turns:'',delimiter:'tab',unit:'minor'},'USD')[0].turns,1);
  for (const input of [fixture.replace('2026-11-24','2026-02-30'),fixture.replace('12.05','1.035'),fixture.replace('USD','CAD'),
    fixture.replace('Turns,Currency','Amount,Currency'),fixture+'\ninvalid,2026-11-01,4']) {
    assert.throws(()=>genericCsvConnector.normalize(Buffer.from(input),settings,'USD'),{code:'PAYMENT_INPUT'});
  }
  assert.throws(()=>genericCsvConnector.normalize(Buffer.from('Ref,Date,Amount\n'+
    Array.from({length:5001},(_,i)=>i+',2026-11-24,1').join('\n')),
  {...settings,machine:'',turns:'',currency:''},'USD'),/5,000/);
});

test('financial settings, expenses and dates are validated independently of browser controls', ()=>{
  assert.equal(financePeriod('2026-01-01','2026-12-31').days,365);
  assert.equal(financePeriod('2026-01-01','2027-01-02'),null);
  assert.equal(financePeriod('2026-12-01','2026-11-30'),null);
  assert.deepEqual(readFinanceSettings({currency:'usd',floor_area:'2500.50'}),{currency:'USD',area:'2500.50'});
  assert.equal(readFinanceSettings({currency:'JPY',floor_area:'200'}),null);
  assert.equal(readExpense({date:'2026-11-02',amount:'-4.00',category:'rent',description:'Rent'}),null);
  assert.equal(readExpense({date:'2026-11-02',amount:'100.05',category:'rent',description:'Rent'}).amount,10005);
  assert.deepEqual(weekdayPerformance([{weekday:'1',days:'2',net:'560'}])[1],{label:'Tuesday',days:2,net:560});
});

test('underperformance requires enough comparable peers and replacement suggestions stay in the catalog category', ()=>{
  const asset = (id,capacity,model_id=id,category_id=4)=>({id,model_id,category_id,current_location:1,attributes:{Capacity:capacity}});
  const assets = [asset(1,'25 lb'),asset(2,'10.9 kg'),asset(3,'26 lb'),asset(4,'60 lb'),asset(5,'25 lb',5,9)];
  const totals = [10,30,32,100,100].map((net,index)=>({asset_id:index+1,net:net*100,turns:5}));
  const flagged = machinePerformance(assets,totals,30)[0];
  assert.equal(flagged.net,1000);
  assert.equal(flagged.perTurn,200);
  assert.equal(flagged.benchmark,3100);
  assert.equal(flagged.underperforming,true);
  assert.equal(machinePerformance(assets,totals,7)[0].underperforming,false);
  assert.equal(machinePerformance(assets,totals.slice(0,2),30)[0].benchmark,null);
  assert.deepEqual(replacementCandidates(flagged,[
    {...assets[0],brand:'A',model_number:'same'}, {...assets[1],brand:'B',model_number:'good'},
    {...assets[3],brand:'A',model_number:'oversized'}, {...assets[4],brand:'A',model_number:'wrong'},
  ]).map(row=>row.model_number),['good']);
});

function ledger() {
  const state = {payments:[],imports:[],expenses:[],aliases:[{machine_key:'R1',asset_id:81}]};
  const assets = [81,82,83].map(id=>({id,name:'Washer '+id,serial_number:'SERIAL'+id,model_id:22,category_id:4,
    current_location:1,attributes:'{"Capacity":"25 lb"}'}));
  const net = rows=>rows.reduce((sum,row)=>sum+row.amount_minor,0);
  async function execute(sql,values=[]) {
    if (sql.startsWith('SELECT * FROM locations')) return [[...(values[0]===3 && values[1]===17?[loc]:[])]];
    if (sql.startsWith('SELECT finance_currency,floor_area_sqft')) return [[loc]];
    if (sql.startsWith('SELECT id,finance_currency')) return [[loc]];
    if (sql.startsWith('SELECT id,serial_number FROM assets')) return [assets];
    if (sql.startsWith('SELECT machine_key,asset_id')) return [state.aliases];
    if (sql.startsWith('SELECT external_id,asset_id')) return [state.payments.filter(row=>values.slice(2).includes(row.external_id))];
    if (sql.startsWith('INSERT INTO payment_imports')) {
      const receipt = {id:state.imports.length+1,source_key:values[2],inserted_rows:values[4],duplicate_rows:values[5],imported_at:'2026-12-08'};
      state.imports.push(receipt);
      return [{insertId:receipt.id}];
    }
    if (sql.startsWith('INSERT INTO payment_transactions')) {
      for(let i=0;i<values.length;i+=9) {
        const [, ,asset_id,,external_id,source_machine_key,activity_date,amount_minor,turns] = values.slice(i,i+9);
        state.payments.push({asset_id,external_id,source_machine_key,activity_date,amount_minor,turns});
      }
      return [{affectedRows:values.length/9}];
    }
    if (sql.startsWith('INSERT INTO location_expenses')) {
      const [,,expense_date,category,description,amount_minor] = values;
      state.expenses.push({id:1,expense_date,category,description,amount_minor});
      return [{insertId:1}];
    }
    if (sql.startsWith('UPDATE location_expenses')) {
      if (values[2]!==loc.id || values[1]!==state.expenses[0]?.id) return [{affectedRows:0}];
      state.expenses.length = 0;
      return [{affectedRows:1}];
    }
    if (sql.startsWith('SELECT asset_id,COALESCE')) {
      return [[...Map.groupBy(state.payments,row=>row.asset_id)].map(([asset_id,rows])=>({
        asset_id,net:net(rows),gross:rows.reduce((sum,row)=>sum+Math.max(0,row.amount_minor),0),
        refunds:rows.reduce((sum,row)=>sum+Math.max(0,-row.amount_minor),0),turns:rows.reduce((sum,row)=>sum+row.turns,0),
      }))];
    }
    if (sql.startsWith('SELECT WEEKDAY')) return [[{weekday:1,days:1,net:1205}]];
    if (sql.startsWith('SELECT a.id,a.name,a.serial_number')) return [assets];
    if (sql.startsWith('SELECT category,SUM')) return [state.expenses.map(row=>({category:row.category,total:row.amount_minor}))];
    if (sql.startsWith('SELECT id,expense_date')) return [state.expenses];
    if (sql.startsWith('SELECT map.source_key')) return [[]];
    if (sql.includes('FROM payment_imports WHERE location_id=?')) return [state.imports.filter(row=>!values[1] || row.id===values[1])];
    assert.fail('Unexpected SQL: '+sql);
  }
  return {state,execute,transaction:work=>work({execute})};
}

test('atomic import skips duplicates, rejects changed transactions, and preserves prior machine attribution',async()=>{
  const {state,transaction} = ledger();
  const rows = normalized();
  const put = input=>importPaymentRows(loc,{id:1},'cards','csv',input,transaction);
  assert.deepEqual(await put(rows),{id:1,inserted:3,duplicates:0});
  state.aliases[0].asset_id = 82;
  assert.deepEqual(await put(rows),{id:2,inserted:0,duplicates:3});
  assert.equal(state.payments[0].asset_id,81);
  assert.equal(state.payments[2].asset_id,null);
  await assert.rejects(put([{...rows[0],amount:111}]),/conflicting values/);
  await assert.rejects(put([{...rows[0],machine:'R2'}]),/different machine identifier/);
  await assert.rejects(put([{...rows[0],externalId:'unknown',machine:'unknown'}]),/Map machine/);
  assert.equal(state.imports.length,2);
  assert.equal(state.payments.length,3);
});

test('location financial routes import a real multipart CSV and restrict report and expense access by role and location',async()=>{
  const {state,execute} = ledger();
  const old = {execute:pool.execute,getConnection:pool.getConnection};
  pool.execute = execute;
  pool.getConnection = async()=>({execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{}});
  const accounts = {
    owner:{id:4,org_id:3,role:'owner',paid_workspace:1,csrf:'form-csrf'},
    accounting:{id:5,org_id:3,role:'accounting',paid_workspace:1,csrf:'form-csrf'},
    staff:{id:6,org_id:3,role:'staff',paid_workspace:1,csrf:'form-csrf'},
    outside:{id:7,org_id:4,role:'owner',paid_workspace:1,csrf:'form-csrf'},
  };
  const app = express();
  const origin = 'https://laundrocat.example';
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{req.user=accounts[req.get('Test-Account')];res.page=(_,html)=>res.send(html);next();});
  registerLocationFinance(app,{origin,privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.body?.csrf===req.user?.csrf?next():res.sendStatus(403)});
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const path = '/workspace/locations/17/financials';
  const request = (url,account,body)=>fetch(base+url,{method:body?'POST':'GET',redirect:'manual',body,
    headers:{Origin:origin,...(account?{'Test-Account':account}:{})}});
  const form = new FormData();
  for (const [key,value] of Object.entries({...settings,csrf:'form-csrf',connector:'csv',source:'card-reader'})) form.set(key,value);
  form.set('file',new Blob([fixture],{type:'text/csv'}),'transactions.csv');
  const input = values=>new URLSearchParams({csrf:'form-csrf',...values});
  try {
    assert.equal((await request(path)).status,401);
    assert.equal((await request(path,'staff')).status,403);
    assert.equal((await request(path,'outside')).status,404);
    assert.equal((await request(path+'/import','staff',form)).status,403);
    const uploaded = await request(path+'/import','accounting',form);
    assert.equal(uploaded.status,303);
    assert.equal(state.payments.length,3);
    assert.equal((await request(path+'/settings','accounting',input({currency:'USD'}))).status,403);
    const expense = await request(path+'/expenses','accounting',input({date:'2026-11-25',category:'fees',description:'Merchant fees',amount:'3.00',currency:'USD'}));
    assert.equal(expense.status,303);
    const report = await request(uploaded.headers.get('location'),'owner');
    assert.equal(report.status,200);
    const html = await report.text();
    assert.match(html,/Import complete. 3 added/);
    assert.match(html,/Operating profit or loss<\/dt><dd><strong>\$11\.06/);
    assert.match(html,/Net machine revenue per turn<\/dt><dd>\$4\.53/);
    assert.match(html,/Net revenue per square foot<\/dt><dd>\$0\.03/);
    assert.equal((await request(path+'/expenses/1/void','outside',input({}))).status,404);
    assert.equal((await request(path+'/expenses/1/void','accounting',input({}))).status,303);
    assert.equal(state.expenses.length,0);
  } finally {
    Object.assign(pool,old);
    await new Promise(resolve=>server.close(resolve));
  }
});
