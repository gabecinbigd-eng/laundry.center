import assert from 'node:assert/strict';
import {once} from 'node:events';
import express from 'express';
import test from 'node:test';
import { accountingCsv } from '../accounting-csv.mjs';
import { csvText, parseCents, qboPayload, reconcile, salesTotal, validateMaps } from '../accounting-model.mjs';
import { authorizeQbo, openQbo, qboClient, sealQbo } from '../accounting-qbo.mjs';
import { createAccountingStore } from '../accounting-store.mjs';
import { registerAccounting } from '../accounting-routes.mjs';

const origin='https://laundrocat.example',config={client:'client',secret:'secret',key:Buffer.alloc(32,13),
  redirect:origin+'/workspace/accounting/qbo/callback'};
const book_date='2026-12-01';
const m={wash_fold:{account_id:'1',item_id:'21'},delivery:{account_id:'2',item_id:'22'},tax_code:{account_id:'30'},
  clearing:{account_id:'3'},bank:{account_id:'4'},fees:{account_id:'5'},tips:{account_id:'6',item_id:'26'},discount:{account_id:'7'}};
const sale={lines:[{code:'wash_fold',minor:1500,taxable:true},{code:'delivery',minor:200,taxable:false}],discount:100,tip:200,tax:95,due:'2026-12-10'};

test('payloads preserve sales components, tax, tips and clearing links',()=>{
  assert.equal(parseCents('0.05'),5);
  assert.equal(parseCents('12.012'),null);
  assert.equal(salesTotal(sale),1895);
  const params={customer:'5',invoice:'6',number:'LCexample'};
  const invoice=qboPayload({kind:'invoice',book_date,total_minor:1895},sale,m,params);
  assert.equal(invoice.TxnTaxDetail.TotalTax,.95);
  assert.equal(invoice.Line.at(-1).DetailType,'DiscountLineDetail');
  assert.equal(invoice.Line[2].SalesItemLineDetail.ItemRef.value,'26');
  const payment=qboPayload({kind:'payment',book_date,total_minor:800},{},m,params);
  assert.equal(payment.Line[0].LinkedTxn[0].TxnId,'6');
  assert.equal(payment.DepositToAccountRef.value,'3');
  const unapplied=qboPayload({kind:'payment',book_date,total_minor:800},{},m,{...params,invoice:null});
  assert.equal(unapplied.Line,undefined);
  const receipt=qboPayload({kind:'refund',book_date,total_minor:1895},sale,m,params);
  assert.equal(receipt.DepositToAccountRef.value,'3');
  const deposit=qboPayload({kind:'deposit',book_date,total_minor:1800},{},m,params);
  assert.equal(deposit.DepositToAccountRef.value,'4');
  assert.equal(deposit.Line[0].DepositLineDetail.AccountRef.value,'3');
  assert.throws(()=>qboPayload({kind:'invoice',book_date,total_minor:1896},sale,m,params),/recorded total/);
});

test('account mappings and balanced journal enforce verified accounting relationships',()=>{
  const accounts=[['1','Income'],['2','Income'],['3','Bank'],['4','Bank'],['5','Expense'],['6','Other Current Liability'],['7','Income']]
    .map(([Id,AccountType])=>({Id,AccountType}));
  const items=[['21','1'],['22','2'],['26','6']].map(([Id,value])=>({Id,IncomeAccountRef:{value}}));
  assert.doesNotThrow(()=>validateMaps(m,accounts,items,[{Id:'30'}]));
  assert.throws(()=>validateMaps({...m,bank:m.clearing},accounts,items,[{Id:'30'}]),/different accounts/);
  assert.throws(()=>validateMaps({...m,wash_fold:{account_id:'2',item_id:'21'}},accounts,items,[{Id:'30'}]),/different account/);
  const lines=[{side:'Debit',code:'fees',minor:255},{side:'Credit',code:'clearing',minor:255}];
  assert.equal(qboPayload({kind:'journal',book_date,total_minor:255},{lines},m,{number:'LCtest'}).Line[0].Amount,2.55);
  assert.throws(()=>qboPayload({kind:'journal',book_date,total_minor:255},{lines:[lines[0],{...lines[1],minor:256}]},m,{number:'LCtest'}),/must match/);
});

test('clearing matches gross less fees and refunds plus adjustments against both balances',()=>{
  const input={gross:10000,fees:300,refunds:700,adjustments:-100,processor:8900,bank:8900,classified:true};
  assert.deepEqual(reconcile(input),{expected:8900,processorDifference:0,bankDifference:0,status:'matched'});
  assert.equal(reconcile({...input,bank:8950}).bankDifference,50);
  assert.equal(reconcile({...input,processor:8800}).status,'difference');
  assert.equal(reconcile({...input,classified:false}).status,'unclassified');
});

test('CSV report formatting is configurable and native QuickBooks candidates respect posting ownership',async()=>{
  const csv=csvText([{name:'=SUM(A1)',amount:-23.50,description:'a,"b"'}],
    [{key:'name',label:'Name'},{key:'amount',label:'Total'},{key:'description',label:'Description'}],';');
  assert.match(csv,/"'=SUM\(A1\)";"-23.5";"a,""b"""/);
  const read=async(sql,params)=>{
    assert.equal(params[0],15);
    return sql.includes('accounting_workspaces')?[{mode:'csv'}]:[{id:'abc',display_name:'Laundry',email:'test@example.com'}];
  };
  const exportFile=await accountingCsv(15,{kind:'customers',delimiter:'tab',columns:'email,display_name',headers:'Contact|Account'},read);
  assert.equal(exportFile.content,'"Contact"\t"Account"\r\n"test@example.com"\t"Laundry"\r\n');
  assert.equal((await accountingCsv(15,{kind:'qbo_customers',confirm:'yes'},read)).content,'"Name","Email"\r\n"Laundry","test@example.com"\r\n');
  await assert.rejects(accountingCsv(15,{kind:'qbo_customers',confirm:'yes'},async()=>[{mode:'native'}]),/owns posting/);
  await assert.rejects(accountingCsv(15,{kind:'payments',from:'2026-11-10',to:'2026-11-01'},read),/reporting period/);
});

test('Intuit OAuth and API calls use official sandbox hosts and protect tokens with tenant-specific authenticated encryption',async()=>{
  const state='a'.repeat(64),realm='123456789';
  const url=new URL(authorizeQbo(config,state));
  assert.equal(url.hostname,'appcenter.intuit.com');
  assert.equal(url.searchParams.get('state'),state);
  assert.equal(url.searchParams.get('scope'),'com.intuit.quickbooks.accounting');
  const saved=sealQbo({access:'access',refresh:'refresh'},7,realm,config.key);
  const row={org_id:7,realm_id:realm,token_cipher:saved.encrypted,token_iv:saved.iv,token_tag:saved.tag};
  assert.equal(openQbo(row,config.key).refresh,'refresh');
  assert.throws(()=>openQbo({...row,org_id:8},config.key));
  const calls=[];
  const api=qboClient(config,async(url,options)=>{
    calls.push({url:new URL(url),options});
    return Response.json(String(url).includes('companyinfo')?{CompanyInfo:{Id:'1',Country:'US'}}:{Invoice:{Id:'5',TotalAmt:10}});
  });
  assert.equal((await api.get(realm,'token','CompanyInfo',realm)).Country,'US');
  await api.create(realm,'token','Invoice',{TxnDate:book_date},'lc'+'a'.repeat(46));
  assert.equal(calls[1].url.hostname,'sandbox-quickbooks.api.intuit.com');
  assert.equal(calls[1].url.searchParams.get('requestid'),'lc'+'a'.repeat(46));
  assert.equal(calls[1].options.headers.Authorization,'Bearer token');
});

test('accounting access is tenant-bound and only verified workspace owners can configure or queue posting',async()=>{
  const app=express();
  const calls=[];
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    const role=req.get('Role');
    req.user=role?{role,id:5,org_id:44,csrf:'csrf',email_verified_at:'now',
      location_ids:req.get('Restricted')?[1]:null,paid_workspace:1,account_status:'active'}:null;
    res.page=(_,html)=>res.send(html);
    next();
  });
  const dashboard={w:{mode:'csv',mapping_revision:1},c:null,m:[],docs:[],jobs:[],reconciliations:[],customers:[],
    merchantInvoices:[],merchantRefunds:[],payouts:[],history:[],configured:true};
  const store={dashboard:async org=>{calls.push(org);return dashboard;},setMap:async user=>calls.push('map:'+user.org_id),
    queue:async user=>calls.push('queue:'+user.org_id)};
  registerAccounting(app,{origin,store,csv:async(org)=>{calls.push('csv:'+org);return {name:'report.csv',content:'sample'};},
    privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.body.csrf===req.user.csrf?next():res.sendStatus(403)});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const call=(path,role,method='GET',opts={})=>fetch('http://127.0.0.1:'+server.address().port+'/workspace/accounting'+path,
    {method,redirect:'manual',headers:{Role:role,Origin:origin,...opts},body:method==='POST'?new URLSearchParams({csrf:'csrf'}):undefined});
  try {
    assert.equal((await call('','staff')).status,403);
    assert.equal((await call('','accounting','GET',{Restricted:'1'})).status,403);
    assert.match(await (await call('','accounting')).text(),/Outstanding invoice balance/);
    assert.equal((await call('/mapping','accounting','POST')).status,403);
    assert.equal((await call('/mapping','owner','POST',{Origin:'https://other.example'})).status,403);
    assert.equal((await call('/mapping','owner','POST')).status,303);
    assert.equal((await call('/queue','owner','POST')).status,303);
    assert.equal((await call('/export.csv','accounting')).status,200);
    assert.deepEqual(calls,[44,'map:44','queue:44','csv:44']);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});

test('production or unapproved accounting jobs stop before making a QuickBooks posting',async()=>{
  let network=0;
  const job={id:5,org_id:10,realm_id:'12',document_id:'doc',mapping_revision:3,attempts:0,age_seconds:0};
  const workspace={mode:'managed',managed_from:book_date,mapping_revision:4,approved_revision:4};
  const c={org_id:10,realm_id:'12',status:'connected',expires_at:'2099-01-01 10:00:00'};
  const sealed=sealQbo({access:'token',refresh:'refresh'},10,'12',config.key);
  Object.assign(c,{token_cipher:sealed.encrypted,token_iv:sealed.iv,token_tag:sealed.tag});
  const records=[];
  const mutate=async fn=>fn({async execute(sql,args){
    if (sql.includes('TIMESTAMPDIFF')) return [[job]];
    if (sql.startsWith('SELECT * FROM accounting_qbo_connections')) return [[c]];
    if (sql.startsWith('SELECT * FROM accounting_workspaces')) return [[workspace]];
    if (sql.startsWith('SELECT id FROM accounting_jobs')) return [[{id:5}]];
    records.push({sql,args});
    return [{affectedRows:1}];
  }});
  const store=createAccountingStore({config,mutate,api:{async create(){network++;}}});
  assert.equal(await store.tick(),true);
  assert.equal(network,0);
  assert.ok(records.some(r=>r.args[0]==='exception'));
});

test('eligible worker posts a balanced journal once and records its realm-bound QuickBooks mapping',async()=>{
  const uuid='94ce6449-a377-404b-9448-98a1d9d3423f',realm='55',org=12;
  const workflow={mode:'managed',managed_from:'2026-01-01',mapping_revision:2,approved_revision:2};
  const sealed=sealQbo({access:'token',refresh:'refresh'},org,realm,config.key);
  const c={org_id:org,realm_id:realm,status:'connected',expires_at:'2099-01-01 00:00:00',
    token_cipher:sealed.encrypted,token_iv:sealed.iv,token_tag:sealed.tag};
  const job={id:25,org_id:org,realm_id:realm,document_id:uuid,mapping_revision:2,attempts:0,age_seconds:60};
  const doc={id:uuid,kind:'journal',book_date,total_minor:300,snapshot:{lines:[
    {code:'fees',side:'Debit',minor:300},{code:'clearing',side:'Credit',minor:300}
  ]}};
  let reference,posted,finished=false;
  const fixture=async work=>work({async execute(sql,args){
    if (sql.includes('TIMESTAMPDIFF')) return [finished?[]:[job]];
    if (sql.startsWith('SELECT * FROM accounting_qbo_connections')) return [[c]];
    if (sql.startsWith('SELECT * FROM accounting_workspaces')) return [[workflow]];
    if (sql.startsWith('SELECT id FROM accounting_jobs')) return [[{id:25}]];
    if (sql.startsWith('SELECT * FROM accounting_documents')) return [[doc]];
    if (sql.startsWith('SELECT * FROM accounting_account_mappings')) return [[{code:'fees',account_id:'2'},{code:'clearing',account_id:'4'}]];
    if (sql.startsWith('SELECT remote_id')) return [reference?[{remote_id:reference.at(-1)}]:[]];
    if (sql.includes('INSERT INTO accounting_external_refs')) reference=args;
    if (sql.includes("SET status='done'")) finished=true;
    return [{affectedRows:1}];
  }});
  const api={find:async()=>[],create:async(...args)=>{
    assert.equal(posted,undefined);
    posted=args;
    return {Id:'71',TotalAmt:3};
  }};
  const store=createAccountingStore({config,mutate:fixture,api});
  assert.equal(await store.tick(),true);
  assert.equal(await store.tick(),false);
  assert.equal(posted[2],'JournalEntry');
  assert.match(posted[4],/^lc[a-z0-9]{46}$/);
  assert.deepEqual(reference,[org,realm,'journal',uuid,'JournalEntry','71']);
});
