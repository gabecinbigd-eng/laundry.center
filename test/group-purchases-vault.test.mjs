import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { pool } from '../db.mjs';
import { campaignOpen, canRelease, changePledge, closeCampaign, readCampaign } from '../group-purchases.mjs';
import { decryptDocument, documentFilename, documentFormat, encryptDocument, readDocument, renewalState } from '../document-vault.mjs';
import { registerDocumentVault } from '../document-vault-routes.mjs';
import { deliverRenewalReminder } from '../vault-notifications.mjs';

const pdf=Buffer.from('%PDF-1.7\nPrivate lease\n%%EOF\n');
const user={id:1,org_id:4,role:'owner',paid_workspace:1,csrf:'vault-form'};
const sample={id:9,status:'open',offer_id:12,part_id:3,category:'supply',closes_on:'2000-01-01',
  minimum_units:4,enabled:1,product_enabled:1,published:1};

test('a group purchase needs the minimum, an enabled offer and a passed campaign deadline',()=>{
  assert.equal(campaignOpen(sample,'2000-01-01'),true);
  assert.equal(canRelease(sample,10,'2000-01-01'),false);
  assert.equal(canRelease(sample,3,'2000-01-02'),false);
  assert.equal(canRelease(sample,4,'2000-01-02'),true);
  assert.equal(Boolean(canRelease({...sample,product_enabled:0},4,'2000-01-02')),false);
  assert.throws(()=>readCampaign({offer:'1',title:'Supplies',minimum:'200',closes:'2000-01-01'},'2000-01-02'),/closing date/);
});

test('group release creates one destination quote per pledge through the same transaction, with no duplicate release',async()=>{
  const campaign={...sample};
  const asks=[];
  const pledges=[
    {org_id:4,location_id:5,user_id:1,postal_code:'75860',quantity:2,service:'parcel',accessorials:'000'},
    {org_id:6,location_id:7,user_id:8,postal_code:'75001',quantity:3,service:'pallet',accessorials:'100'},
  ];
  const run=work=>work({async execute(sql,args){
    if (sql.includes('FROM group_purchase_campaigns g')) return [[campaign]];
    if (sql.startsWith('SELECT * FROM group_purchase_pledges')) return [pledges];
    if (sql.startsWith('INSERT INTO supplier_quote_requests')) {
      asks.push(args);
      return [{insertId:asks.length}];
    }
    if (sql.startsWith('UPDATE group_purchase_pledges')) {
      pledges.find(row=>row.location_id===args[2]).quote_id=args[0];
      return [{}];
    }
    if (sql.startsWith('UPDATE group_purchase_campaigns')) {
      campaign.status='released';
      return [{}];
    }
    assert.fail(sql);
  }});
  const body={action:'release',price:'10.50',reference:'Supplier volume quote #3'};
  assert.equal(await closeCampaign(9,body,run),2);
  assert.deepEqual(asks.map(args=>args.slice(6,10)),[['75860',2,'parcel','000'],['75001',3,'pallet','100']]);
  assert.deepEqual(pledges.map(row=>row.quote_id),[1,2]);
  assert.equal(await closeCampaign(9,body,run),0);
  assert.equal(asks.length,2);
});

test('pledging uses the registered location ZIP and stays within the workspace',async()=>{
  let saved;
  const open={...sample,closes_on:'2999-01-01'};
  const run=work=>work({async execute(sql,args){
    if (sql.includes('FROM group_purchase_campaigns g')) return [[open]];
    if (sql.startsWith('SELECT id,postal_code')) return [[...(args[0]===5 && args[1]===4?[{id:5,postal_code:'75860-4567',country:'United States'}]:[])]];
    if (sql.startsWith('INSERT INTO group_purchase_pledges')) {saved=args;return [{}];}
    assert.fail(sql);
  }});
  await changePledge(user,9,{action:'pledge',location:'5',postal:'99999',quantity:'3',service:'parcel'},run);
  assert.equal(saved[5],'75860');
  await assert.rejects(changePledge(user,9,{action:'pledge',location:'6',quantity:'3',service:'parcel'},run),/your workspace/);
});

test('vault validates renewal input and authenticates encrypted file bytes and location',()=>{
  const prior=process.env.DOCUMENT_VAULT_KEY;
  process.env.DOCUMENT_VAULT_KEY='ab'.repeat(32);
  try {
    assert.deepEqual(documentFormat(pdf),['application/pdf','pdf']);
    assert.equal(documentFormat(Buffer.from('%PDF-1.7\nno footer')),null);
    assert.equal(documentFilename('../../landlord agreement.pdf','pdf'),'landlord agreement.pdf');
    assert.equal(readDocument({title:'Lease',category:'lease',renewal_on:'2026-12-09',reminder_days:'30'}).days,30);
    assert.throws(()=>readDocument({title:'Lease',category:'lease',renewal_on:'2026-02-31',reminder_days:'30'}),/renewal date/);
    assert.equal(renewalState('2026-12-09',30,'2026-12-08'),'Renewal due in 1 day');
    assert.equal(renewalState('2026-12-07',30,'2026-12-08'),'Overdue');
    const cipher=encryptDocument(pdf,5,'lease.pdf');
    assert.notDeepEqual(cipher.encrypted,pdf);
    const row={location_id:5,filename:'lease.pdf',encrypted_file:cipher.encrypted,iv:cipher.iv,tag:cipher.tag};
    assert.deepEqual(decryptDocument(row),pdf);
    assert.throws(()=>decryptDocument({...row,location_id:6}));
  } finally {
    if (prior===undefined) delete process.env.DOCUMENT_VAULT_KEY; else process.env.DOCUMENT_VAULT_KEY=prior;
  }
});

test('vault routes encrypt a multipart upload and scope downloads to the owning workspace',async()=>{
  const save=pool.execute, prior=process.env.DOCUMENT_VAULT_KEY;
  process.env.DOCUMENT_VAULT_KEY='cd'.repeat(32);
  let item;
  pool.execute=async function(sql,args) {
    if (sql.startsWith('SELECT id FROM locations')) return [[...(args[0]===5 && args[1]===4?[{id:5}]:[])]];
    if (sql.startsWith('INSERT INTO location_documents')) {
      const [location_id,,title,category,filename,content_type,,encrypted_file,iv,tag,renewal_on,reminder_days]=args;
      item={id:6,location_id,title,category,filename,content_type,encrypted_file,iv,tag,renewal_on,reminder_days};
      return [{insertId:item.id}];
    }
    if (sql.includes('FROM location_documents d JOIN locations l')) return [[...(args[0]===6 && args[1]===4 && item?[item]:[])]];
    assert.fail(sql);
  };
  const app=express(),origin='https://laundrocat.example';
  app.use((req,res,next)=>{
    const role=req.get('Test-Role');
    req.user=role==='owner'?user:role==='outside'?{...user,org_id:7}:role==='staff'?{...user,role:'staff'}:null;
    res.page=(_,html)=>res.send(html);
    next();
  });
  registerDocumentVault(app,{origin,privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(_req,res)=>res.sendStatus(403)});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const host='http://127.0.0.1:'+server.address().port+'/workspace/document-vault';
  const call=(path,role,body)=>fetch(host+path,{method:body?'POST':'GET',headers:{Origin:origin,...(role?{'Test-Role':role}:{})},
    body,redirect:'manual'});
  const upload=(csrf)=> {
    const form=new FormData();
    for (const [key,value] of Object.entries({csrf,location:'5',title:'Main lease',category:'lease',renewal_on:'2026-12-21',reminder_days:'30'})) form.set(key,value);
    form.set('file',new Blob([pdf],{type:'text/html'}),'lease.pdf');
    return form;
  };
  try {
    assert.equal((await call('/upload','staff',upload(user.csrf))).status,403);
    assert.equal((await call('/upload','owner',upload('bad'))).status,403);
    const uploaded=await call('/upload','owner',upload(user.csrf));
    assert.equal(uploaded.status,303);
    assert.notDeepEqual(item.encrypted_file,pdf);
    assert.equal((await call('/6/download','outside')).status,404);
    assert.equal((await call('/6/download')).status,401);
    const downloaded=await call('/6/download','owner');
    assert.match(downloaded.headers.get('content-disposition'),/attachment; filename="?lease\.pdf"?$/);
    assert.equal(downloaded.headers.get('content-type'),'application/pdf');
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),pdf);
  } finally {
    pool.execute=save;
    if (prior===undefined) delete process.env.DOCUMENT_VAULT_KEY; else process.env.DOCUMENT_VAULT_KEY=prior;
    await new Promise(resolve=>server.close(resolve));
  }
});

test('renewal mail uses a stable key and excludes attachments',async()=>{
  const sqls=[];
  const db={async execute(sql){
    sqls.push(sql);
    return sql.startsWith('SELECT j.attempts')?[[{attempts:1,renewal_on:'2026-12-22',location:'Teague',email:'owner@example.test'}]]:
      [{affectedRows:1}];
  }};
  const job={document_id:7,renewal_on:'2026-12-22',recipient_id:8};
  assert.equal(await deliverRenewalReminder(job,'https://laundrocat.example',{db,send:async(to,subject,body,key)=>{
    assert.equal(to,'owner@example.test');
    assert.match(subject,/renewal reminder/i);
    assert.match(body,/\/workspace\/document-vault/);
    assert.equal(key,'laundrocat-renewal-7-2026-12-22-8');
    return true;
  }}),true);
  assert.match(sqls.at(-1),/sent_at=UTC_TIMESTAMP/);
});
