import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { once } from 'node:events';
import { initialFinancingPartners } from '../data/financing-partners.mjs';
import { emptyFinancingPartner, financeLink, readFinancingPartner, seedFinancingPartners } from '../financing-directory.mjs';
import { registerFinancingDirectory } from '../financing-directory-routes.mjs';

test('seeded providers distinguish documented API access, public compensation, and actual approval', async()=>{
  assert.equal(initialFinancingPartners.length,11);
  assert.equal(new Set(initialFinancingPartners.map(row=>row.seed_key)).size,11);
  const records = new Map();
  const db = {async execute(sql,values) {
    assert.match(sql,/INSERT IGNORE INTO financing_partners/);
    if (records.has(values[0])) return [{affectedRows:0}];
    records.set(values[0],values[1]);
    return [{affectedRows:1}];
  }};
  assert.equal(await seedFinancingPartners(initialFinancingPartners,db),11);
  records.set('approve','Admin edited name');
  assert.equal(await seedFinancingPartners(initialFinancingPartners,db),0);
  assert.equal(records.get('approve'),'Admin edited name');
  for (const row of initialFinancingPartners) {
    const {record,errors} = readFinancingPartner({...emptyFinancingPartner,...row});
    assert.deepEqual(errors,[],row.name);
    assert.equal(record.relationship,'research');
    assert.ok(!['sandbox','production'].includes(record.api_status));
    assert.notEqual(record.compensation_status,'agreed');
  }
});

test('evidence and application links require HTTPS and URL credentials are rejected',()=>{
  assert.equal(financeLink('https://example.com/path'),'https://example.com/path');
  for (const url of ['javascript:alert(1)','//example.com','http://example.com','https://alice:secret@example.com']) {
    assert.equal(financeLink(url),null);
  }
  const {errors} = readFinancingPartner({...emptyFinancingPartner,name:'Example',
    api_status:'documented',verified_on:'2026-12-08',application_url:'javascript:alert(1)'});
  assert.equal(errors.length,3);
});

test('catalog lender routes restrict reads and writes to admins and persist partner metadata',async()=>{
  const origin = 'https://laundrocat.example';
  const seed = {id:5,...emptyFinancingPartner,...initialFinancingPartners[0]};
  let record = seed;
  const app = express();
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    const role = req.get('Test-Role');
    req.user=role?{role,is_admin:role==='admin',csrf:'token'}:null;
    res.page=(_,html)=>res.send(html);
    next();
  });
  registerFinancingDirectory(app,{origin,
    privatePage:(req,res,next)=>req.user?next():res.sendStatus(401),
    protectedWrite:(req,res,next)=>req.user?.csrf && req.body?.csrf===req.user.csrf?next():res.sendStatus(403),
    read:async(sql,args)=>sql.includes('WHERE id=')?(args[0]===record.id?[record]:[]):
      (!args[0] || args[0]===record.partner_type?[record]:[]),
    save:async(key,input)=>{
      if (key && key!==record.id) return null;
      record={id:key||5,...input};
      return record.id;
    },
  });
  const server = app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const root='/catalog/financing';
  const call = (path,role,body,source=origin)=>fetch('http://127.0.0.1:'+server.address().port+root+path,{
    method:body?'POST':'GET',redirect:'manual',headers:{Origin:source,...(role?{'Test-Role':role}:{})},body,
  });
  const form = extra=>new URLSearchParams({...emptyFinancingPartner,name:'Example & partner',csrf:'token',...extra});
  try {
    assert.equal((await call('')).status,401);
    assert.equal((await call('','owner')).status,403);
    assert.equal((await call('/5','owner',form({}))).status,403);
    assert.equal((await call('/5','admin',form({csrf:'wrong'}))).status,403);
    assert.equal((await call('/5','admin',form({}),'https://example.net')).status,403);
    assert.match(await (await call('?type=marketplace','admin')).text(),/Public API docs/);
    assert.match(await (await call('?type=reseller','admin')).text(),/No financing partners/);
    assert.match(await (await call('/5','admin')).text(),/LaundroCat relationship/);
    assert.equal((await call('/5','admin',form({api_status:'documented'}))).status,422);
    const result = await call('/5','admin',form({relationship:'contacted',compensation:'referral'}));
    assert.equal(result.status,303);
    assert.equal(record.relationship,'contacted');
    assert.equal(record.compensation_status,'unconfirmed');
    assert.match(await (await call('/5','admin')).text(),/Example &amp; partner/);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});
