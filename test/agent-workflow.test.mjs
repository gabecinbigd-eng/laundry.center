import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { once } from 'node:events';
import { randomUUID,generateKeyPairSync,sign } from 'node:crypto';
import { actions, openWorkflow, team } from '../agent-workflow.mjs';
import { countdown, identify, registerAgentAdmin } from '../agent-admin.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'lc-team-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'team.sqlite');
}
const owner={role:'owner',principal:'1'};
const configure={action:'configure',paused:'0',launch:'',version:0,request:randomUUID()};
test('eight project profiles, separate admin identities and Chicago launch date',()=>{
  assert.equal(Object.keys(team).length,8);
  for(const [id,p] of Object.entries(team)) {
    const file=readFileSync(new URL('../.codex/agents/'+id+'.toml',import.meta.url),'utf8');
    assert.ok(file.includes(p.email)&&file.includes('name = "'+id+'"'));
  }
  const user={id:1,is_admin:1,account_status:'active'};
  assert.deepEqual(identify(user,{LC_AGENT_OWNER_ID:'1'}),owner);
  assert.equal(identify(user,{LC_AGENT_OWNER_ID:'1',LC_AGENT_QA_ID:'1'}),undefined);
  assert.equal(identify({...user,is_admin:0},{LC_AGENT_OWNER_ID:'1'}),undefined);
  assert.match(countdown('2027-03-15','2027-03-12'),/3 calendar days \/ 1 weekdays/);
  assert.equal(countdown('','2027-03-12'),'Not set');
});

test('persistent manual lifecycle, blocked work, replay, stale review and release denial',t=>{
  const file=fixture(t);
  let store=openWorkflow(file, ({sha,pr,action})=>action==='screen'||sha==='a'.repeat(40) && pr==='fixture');
  t.after(()=>store.close());
  let current;
  const sha='a'.repeat(40);
  function run(action,role,extra={},principal=role) {
    const fields=Object.fromEntries(actions[action][3].split(' ').map(key=>[key,'fixture']));
    current=store.apply({role,principal},{ticket:current?.id,version:current?.version,action,request:randomUUID(),
      ...fields,priority:'1',checksPassed:'yes',sha,...extra});
  }
  assert.throws(()=>run('suggest','po'),/paused/);
  store.apply(owner,configure);
  const request=randomUUID();
  run('suggest','po',{request});
  run('plan','pm');
  assert.throws(()=>run('discover','po',{request}),/Duplicate/);
  assert.throws(()=>run('discover','po',{version:1}),/Stale/);
  run('discover','po');
  assert.throws(()=>run('prioritize','po'),/denied/);
  run('prioritize','pdm');
  assert.throws(()=>run('refine','ba'),/denied/);
  assert.throws(()=>run('screen','sec',{},'pdm'),/Independent/);
  run('screen','sec');
  run('refine','ba');
  run('block','ba');
  assert.throws(()=>run('ready','ba'),/denied/);
  run('resume','pm');
  run('ready','ba');
  run('claim','dev');
  assert.throws(()=>run('submit','dev',{checksPassed:'no'}),/pass/);
  run('submit','dev');
  assert.throws(()=>run('accept','pdm',{},'dev'),/Self/);
  assert.throws(()=>run('accept','pdm',{sha:'b'.repeat(40)}),/mismatch/);
  run('accept','pdm');
  run('test','qa');
  run('reject','qa');
  assert.equal(current.product,undefined);
  run('claim','dev');
  run('submit','dev');
  run('accept','pdm');
  run('test','qa');
  run('pass','qa');
  run('preflight','ops');
  assert.throws(()=>run('queue','ops'),/unavailable/);
  store.close();
  store=openWorkflow(file, ({sha,pr,action})=>action==='screen'||sha==='a'.repeat(40) && pr==='fixture');
  const [defect,reopened]=store.list();
  assert.deepEqual(reopened,current);
  assert.equal(defect.kind,'bug');
  assert.equal(defect.parentId,current.id);
  assert.equal(defect.reproduction,'fixture');
  assert.equal(store.history(current.id).length,current.version);
  run('changed','dev');
  assert.equal(current.qa,undefined);
  assert.throws(()=>run('queue','ops'),/denied/);
});

test('admin endpoints restrict access, escape content and export report',async t=>{
  const env={LC_AGENT_DATABASE:fixture(t),LC_AGENT_OWNER_ID:'1'};
  const app=express();
  app.use(express.urlencoded({extended:false}));
  app.use((req,res,next)=>{
    req.user={id:req.headers.account,is_admin:1,account_status:'active',csrf:'test'};
    res.page=(_,body)=>res.send(body);
    next();
  });
  registerAgentAdmin(app,(_req,_res,next)=>next(),(req,res,next)=>req.body.csrf==='test'?next():res.sendStatus(403),env);
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/admin/agents';
  const headers={account:'1'};
  const post=body=>fetch(url,{method:'POST',headers,body:new URLSearchParams(body),redirect:'manual'});
  assert.equal((await fetch(url,{headers:{account:'2'}})).status,403);
  assert.equal((await fetch(url+'/report')).status,403);
  assert.equal((await post(configure)).status,403);
  assert.equal((await post({...configure,csrf:'test'})).status,303);
  assert.equal((await post({csrf:'test',action:'suggest',title:'<hi>',need:'test',request:randomUUID()})).status,303);
  assert.match(await (await fetch(url,{headers})).text(),/&lt;hi&gt;/);
  const response=await post({csrf:'test',action:'bug',need:'<broken>',parentId:'LC-1',impact:'core',request:randomUUID()});
  assert.equal(response.headers.get('location'),'/admin/agents?id=2');
  const read=async path=>(await fetch(url+path,{headers})).text();
  assert.match(await read('?id=1'),/Core bugs prevent completion · LC-2/);
  assert.match(await read('?id=2'),/Parent LC-1/);
  const bugs=await read('?filter=bug&q=broken');
  assert.match(bugs,/&lt;broken&gt;/);
  assert.doesNotMatch(bugs,/&lt;hi&gt;|<broken>/);
  assert.match(await (await fetch(url+'/report',{headers})).text(),/No release/);
  const db=openWorkflow(env.LC_AGENT_DATABASE);
  t.after(()=>db.close());
  db.apply(owner,{action:'discover',ticket:1,version:1,request:randomUUID(),source:'fixture'});
  db.apply({role:'pdm',principal:'3'},{action:'prioritize',ticket:1,version:2,request:randomUUID(),
    priority:'1',evidence:'fixture',criteria:'fixture'});
  const input={csrf:'test',ticket:'1',version:'3',action:'screen',risk:'fixture',safeguards:'fixture',request:randomUUID()};
  assert.equal((await post(input)).status,409);
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  env.LC_BRUCE_PUBLIC_KEY=Buffer.from(publicKey.export({format:'pem',type:'spki'})).toString('base64');
  env.LC_BRUCE_OWNER_ID='2';
  assert.equal((await post(input)).status,409);
  env.LC_BRUCE_OWNER_ID='1';
  assert.match(await read('?id=1'),/Prepare for signature/);
  const page=await (await post(input)).text();
  const claim=JSON.parse(page.match(/<textarea readonly rows="9">([^<]+)<\/textarea>/)[1].replaceAll('&quot;','"'));
  assert.deepEqual(claim,{principal:'1',role:'sec',action:'screen',ticket:1,version:3,fields:{risk:'fixture',safeguards:'fixture'}});
  assert.equal(db.history(1).length,3);
  const payload=JSON.stringify({claim,expires:Date.now()+240000});
  const receipt=JSON.stringify({payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')});
  assert.equal((await post({...input,receipt,risk:'modified'})).status,409);
  assert.equal((await post({...input,receipt})).status,303);
  assert.equal(db.history(1)[0].principal,'1');
  assert.equal(db.history(1)[0].role,'sec');
  assert.equal((await post({...input,receipt,request:randomUUID()})).status,409);
  assert.match(await read('?id=1'),/Mike · Analyst/);
});
