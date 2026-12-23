import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {actions,openWorkflow} from '../agent-workflow.mjs';
import {stages,statusOf,coreBlockers} from '../ticket-flow.mjs';
import {evidenceReader} from '../ticket-evidence.mjs';

function fixture(t,kind='suggest'){
  const store=openWorkflow(':memory:',()=>true);
  t.after(()=>store.close());
  const owner={role:'owner',principal:'owner'};
  store.apply(owner,{action:'configure',version:0,paused:'0',launch:'',request:randomUUID()});
  const create=(action,fields)=>store.apply(owner,{action,need:'Test prompt',impact:'core',request:randomUUID(),...fields});
  let row=create(kind);
  function run(action,extra={}){
    const role=actions[action][0].split(' ')[0];
    const fields=Object.fromEntries(actions[action][3].split(' ').map(k=>[k,'fixture']));
    row=store.apply({role,principal:role},{action,ticket:row.id,version:row.version,request:randomUUID(),
      ...fields,artifact:'d'.repeat(64),priority:'1',sha:'a'.repeat(40),masterSha:'b'.repeat(40),checksPassed:'yes',releaseId:'R1',...extra});
    return row;
  }
  return {run,create,store,current:()=>row};
}
const path=['discover','prioritize','screen','refine','ready','claim','submit','accept','test','pass','preflight','merge','mastercheck','release','verify'];
for(const kind of ['suggest','bug']) test(kind+' follows the full audited path with non-core defects',t=>{
  const {run,create,store,current}=fixture(t,kind);
  assert.equal(current().title,'Test prompt');
  const observed=new Set([statusOf(current())]);
  for(const action of path){
    if(action==='preflight') assert.throws(()=>run('merge'),/preflight/);
    if(action==='merge') assert.throws(()=>run('release'),/denied/);
    if(action==='release') assert.throws(()=>run('release',{masterSha:'c'.repeat(40)}),/mismatch/);
    const row=run(action,kind==='suggest'?{roi:'12%',ttr:'6 months'}:{});
    observed.add(statusOf(row));
  }
  assert.equal(current().roi,kind==='suggest'?'12%':undefined);
  create('bug',{parentId:'LC-1',impact:'non-core'});
  assert.equal(store.list()[0].sourceRelease,'R1');
  assert.throws(()=>run('done',{sanity:''}),/sanity/);
  assert.throws(()=>run('done',{releaseId:'R2'}),/mismatch/);
  observed.add(statusOf(run('done')));
  assert.deepEqual([...observed],stages);
  assert.equal(statusOf(store.list()[0]),'Gathering Info');
});
test('release-only core defect blocks completion until independently verified',t=>{
  const {run,create}=fixture(t);
  for(const action of path) run(action);
  create('bug',{sourceRelease:'R1'});
  assert.throws(()=>run('done'),/core bugs/);
});
test('failed verification atomically opens a linked bug and blocks the parent',t=>{
  const {run,store}=fixture(t);
  for(const action of path) run(action);
  const parent=run('fail');
  assert.equal(statusOf(parent),'Blocked');
  const [bug]=coreBlockers(store.list(),parent);
  assert.equal(bug.sourceRelease,'R1');
  assert.equal(bug.reproduction,'fixture');
  assert.throws(()=>run('resume'),/core bugs/);
});
test('private approval binds fields and version and expires',t=>{
  const dir=mkdtempSync(join(tmpdir(),'lc-proof-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const claim={role:'qa',action:'done',ticket:1,version:10,fields:{smoke:'ok'}};
  const check=evidenceReader(dir);
  assert.equal(check(claim),false);
  writeFileSync(join(dir,'qa.pub'),publicKey.export({format:'pem',type:'spki'}));
  function issue(expires){
    const payload=JSON.stringify({claim,expires});
    const signature=sign(null,Buffer.from(payload),privateKey).toString('base64');
    writeFileSync(join(dir,'LC-1-v10-done.json'),JSON.stringify({payload,signature}));
  }
  issue(Date.now()+60000);
  assert.equal(check(claim),true);
  assert.equal(check({...claim,fields:{smoke:'changed'}}),false);
  assert.equal(check({...claim,version:11}),false);
  issue(Date.now()-1);
  assert.equal(check(claim),false);
});

test('security returns unsafe scope to Product and revision voids clearance',t=>{
  const {run,current}=fixture(t);
  run('discover');
  run('prioritize');
  assert.throws(()=>run('refine'),/denied/);
  run('sendback');
  assert.equal(current().criteria,undefined);
  assert.throws(()=>run('screen'),/denied/);
  run('prioritize');
  run('screen');
  run('refine');
  run('revise');
  assert.equal(current().screenedBy,undefined);
  assert.equal(current().safeguards,undefined);
  run('prioritize');
  assert.throws(()=>run('refine'),/denied/);
});
test('MASTER security binds QA outcome and artifact and a blocker forces renewed clearance',t=>{
  const {run,current}=fixture(t,'bug');
  for(const action of path.slice(0,path.indexOf('mastercheck'))) run(action);
  assert.throws(()=>run('release'),/denied/);
  assert.throws(()=>run('mastercheck',{masterSha:'f'.repeat(40)}),/mismatch/);
  assert.throws(()=>run('mastercheck',{artifact:'unknown'}),/digest/);
  run('mastercheck');
  assert.throws(()=>run('release',{artifact:'e'.repeat(64)}),/clearance/);
  run('block');
  run('resume');
  assert.equal(current().masterReviewer,undefined);
  assert.throws(()=>run('release'),/denied/);
  run('mastercheck');
  run('release');
  assert.throws(()=>run('monitor',{releaseId:'other'}),/mismatch/);
  assert.equal(run('monitor').state,'Released');
  run('verify');
  run('done');
  assert.equal(run('monitor').state,'Done');
});
test('read-only production checklist reports missing response controls',async()=>{
  const {checkBaseline}=await import('../scripts/production-security-check.mjs');
  const headers=new Headers({
    'content-security-policy':"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'x-content-type-options':'nosniff','referrer-policy':'strict-origin-when-cross-origin'
  });
  const health={status:'ok',service:'laundrocat'};
  assert.ok(Object.values(checkBaseline(headers,health)).every(Boolean));
  headers.delete('content-security-policy');
  headers.set('x-powered-by','fixture');
  const checks=checkBaseline(headers,health);
  assert.equal(checks.contentPolicy,false);
  assert.equal(checks.frameworkHidden,false);
});
