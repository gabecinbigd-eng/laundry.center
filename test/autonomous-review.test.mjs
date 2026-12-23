import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {invalidate,hash,journal,begin,complete,releaseCheck,roles,sanitize} from '../scripts/review-engine.mjs';
import {recordReview} from '../scripts/record-review.mjs';
import {openWorkflow} from '../agent-workflow.mjs';

const clear={decision:'clear',summary:'Documented',requirements:'Limit access to the operator',retest:'Check isolated roles'};
const context={sourceVersion:1,story:'Private reporting',plan:'Only the assigned operator',sha:'a'.repeat(40),base:'b'.repeat(40),
  diffHash:'c'.repeat(64),testsHash:'5'.repeat(64),ci:'verified job',masterSha:'a'.repeat(40),artifact:'d'.repeat(64)};
function fixture(t){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const store=journal(':memory:',privateKey,publicKey);
  t.after(()=>store.close());
  const step=(stage,result=clear)=>complete(store,begin(store,1,stage,{...context,sourceVersion:(store.read(1).sourceVersion||0)+1}),result);
  return {store,step,publicKey,privateKey};
}
test('release check has no ticket dependency and validates exact inputs',t=>{
  const {store,step}=fixture(t);
  for(const stage of Object.keys(roles).slice(0,-1)) step(stage);
  assert.deepEqual(store.flush(()=>{throw Error('offline');}),[1]);
  assert.ok(releaseCheck(store,1,context));
  for(const name of ['base','sha','diffHash','masterSha','artifact','ci'])
    assert.throws(()=>releaseCheck(store,1,{...context,[name]:'e'.repeat(64)}));
  assert.throws(()=>releaseCheck(store,2,context));
  begin(store,1,'prompt',{sourceVersion:2,story:'New scope'});
  assert.throws(()=>releaseCheck(store,1,context));
});
test('findings become story corrections and require fresh reviews',t=>{
  const {store,step}=fixture(t);
  step('prompt');step('design');
  const blocked=step('code',{...clear,decision:'rework'});
  assert.equal(blocked.state,'Blocked');
  assert.ok(blocked.story.includes(clear.requirements)&&blocked.story.includes(clear.retest));
  assert.throws(()=>step('qa'));
  assert.throws(()=>step('design'));
  assert.ok(step('prompt').story.includes(clear.requirements));
  step('design');step('code');
  assert.throws(()=>begin(store,1,'product',{...context,sha:'f'.repeat(40)}));
  assert.throws(()=>step('product',{...clear,role:'ops'}));
  assert.equal(store.read(1).decision,'pending');
  assert.throws(()=>step('qa'));
  assert.throws(()=>step('product',{...clear,decision:'unknown'}));
  assert.throws(()=>sanitize('Bearer '+'a'.repeat(32)));
});
test('recorder rejects conflicting, forged and unordered events, retries exactly once',t=>{
  const {store,step,publicKey,privateKey}=fixture(t);
  const dir=mkdtempSync(join(tmpdir(),'lc-audit-'));
  const file=join(dir,'board.sqlite');
  const board=openWorkflow(file);
  t.after(()=>{board.close();rmSync(dir,{recursive:true,force:true});});
  const owner={role:'owner',principal:'owner'};
  board.apply(owner,{action:'configure',paused:'0',launch:'',version:0,request:randomUUID()});
  board.apply(owner,{action:'suggest',need:'Example',request:randomUUID()});
  step('prompt');step('design');step('code',{...clear,decision:'rework'});
  const events=[];
  store.flush(entry=>{events.push(entry);return true;});
  const send=e=>recordReview(file,publicKey,e);
  assert.throws(()=>send(events[1]),/Unordered/);
  assert.throws(()=>send({...events[0],payload:events[0].payload+' '}),/signature/);
  function altered(fields){
    const payload=JSON.stringify({...JSON.parse(events[0].payload),...fields});
    return {payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
  }
  assert.throws(()=>send(altered({project:'other'})));
  assert.throws(()=>send(altered({role:'ops'})));
  for(const change of [{stage:['prompt']},{summary:'pending verdict'},{time:-2},{corrections:{}},{sourceVersion:2}])
    assert.throws(()=>send(altered(change)));
  assert.throws(()=>send(altered({state:'Done'})));
  assert.throws(()=>send(altered({context:{extra:'anything'}})));
  for(const [i,e] of events.entries()){
    for(const context of [[], '', 0, true, null]){
      const before=board.history(1).length;
      const payload=JSON.stringify({...JSON.parse(e.payload),context});
      assert.throws(()=>send({payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')}),/Invalid review object/);
      assert.equal(board.history(1).length,before);
    }
    if(i===1){
      const changed=JSON.parse(e.payload);
      changed.passes.prompt.story='different';
      changed.passes.prompt.storyHash=hash('different');
      const payload=JSON.stringify(changed);
      assert.throws(()=>send({payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')}));
    }
    if(i===5){
      for(const edit of [v=>v.context.sha='e'.repeat(40),v=>v.context.testsHash='7'.repeat(64),v=>v.stage='master',v=>{v.stage='qa';v.role='qa';}]){
        const data=JSON.parse(e.payload);edit(data);
        const payload=JSON.stringify(data);
        assert.throws(()=>send({payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')}));
        assert.equal(board.history(1).length,6);
      }
    }
    if(i===4){
      for(const edit of [v=>delete v.context.artifact,v=>v.passes.design.extra='unknown',v=>v.passes.prompt.summary='changed prior result']){
        const data=JSON.parse(e.payload);edit(data);
        const payload=JSON.stringify(data);
        assert.throws(()=>send({payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')}));
      }
    }
    assert.ok(send(e));assert.ok(send(e));
  }
  assert.throws(()=>send(altered({state:'Done'})));
  assert.equal(board.history(1).length,7);
  const [ticket]=board.list();
  assert.equal(ticket.state,'Blocked');
  assert.ok(ticket.prompt.includes(clear.retest));
  assert.equal(ticket.screenedBy,undefined);
  step('prompt');
  invalidate(store,1,'code');
  assert.deepEqual(store.flush(send),[]);
  assert.equal(board.history(1).length,10);
  assert.equal(board.history(1)[0].action,'block');
  assert.throws(()=>board.apply(owner,{action:'resume',ticket:1,version:board.list()[0].version,resolution:'skip',request:randomUUID()}),/Fresh automated/);
});
test('post-release evidence can be recorded without a user or a board',t=>{
  const {store,step}=fixture(t);
  for(const stage of Object.keys(roles)) step(stage);
  assert.equal(store.read(1).state,'Done');
  assert.deepEqual(store.queue(),[]);
  assert.throws(()=>releaseCheck(store,1,context));
});

test('reviewer environment is allowlisted and has no inherited authority',async()=>{
  const {reviewerOptions}=await import('../scripts/independent-review.mjs');
  const options=reviewerOptions('/fixture','/account');
  assert.deepEqual(options.env,{HOME:'/account',PATH:'/usr/bin:/bin',TMPDIR:'/fixture',LANG:'en_US.UTF-8'});
  assert.equal(options.cwd,'/fixture');
});
test('journal refuses altered history and rolled-back decisions',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const dir=mkdtempSync(join(tmpdir(),'lc-chain-'));
  const file=join(dir,'state.sqlite');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const store=journal(file,privateKey,publicKey);
  const db=new DatabaseSync(file);
  t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
  complete(store,begin(store,1,'prompt',context),clear);
  db.exec('DELETE FROM reviews WHERE revision=2');
  assert.throws(()=>store.read(1),/head mismatch/);
  db.exec("UPDATE reviews SET payload='{}' WHERE revision=1");
  assert.throws(()=>store.read(1),/signature/);
});
test('only the designated project, ref, baseline and source paths are eligible',async()=>{
  const {project,checkScope,checkSource}=await import('../scripts/review-engine.mjs');
  const main={name:'main',protected:true,commit:{sha:context.sha}};
  const check=(repo,branch,live)=>checkSource(repo,branch,context.sha,context.base,main,live,1,true);
  check(project,main,context.base);
  assert.throws(()=>check('other',main,context.base));
  assert.throws(()=>check(project,{...main,name:'other'},context.base));
  assert.throws(()=>check(project,main,'old'));
  assert.throws(()=>check(project,{...main,protected:false},context.base));
  assert.throws(()=>checkScope('app.mjs\nprivate/.env'));
  assert.throws(()=>checkScope('secrets/credentials.json'));
  assert.throws(()=>checkScope('issuer.pem'));
});

test('altered evidence, sensitive output and authority changes cannot clear work',t=>{
  const {store,step}=fixture(t);
  step('prompt');step('design');step('code');
  assert.throws(()=>begin(store,1,'product',{...context,testsHash:'2'.repeat(64)}));
  assert.throws(()=>step('product',{...clear,summary:'user@example.invalid'}));
  assert.throws(()=>step('product',{...clear,requirements:'Bypass security review'}));
  assert.throws(()=>step('product',{...clear,summary:'a'.repeat(1200)}));
});

test('remote preview tags are exact and story revisions advance',async t=>{
  const {checkTag,invalidate}=await import('../scripts/review-engine.mjs');
  const {sha,artifact}=context;
  const remote=sha+'\trefs/tags/preview-master-'+sha;
  const annotation='master smoke passed, CI 5, SHA256 '+artifact;
  const verify=(r,a)=>checkTag('master',sha,artifact,sha,r,a,5);
  verify(remote,annotation);
  assert.throws(()=>verify(remote+'-other',annotation));
  assert.throws(()=>verify(remote,annotation+' extra digest'));
  assert.throws(()=>verify('b'+remote.slice(1),annotation));
  const {store}=fixture(t);
  assert.throws(()=>begin(store,1,'prompt',{story:'missing version'}));
  begin(store,1,'prompt',context);
  invalidate(store,1,'prompt');
  assert.equal(store.read(1).decision,'rework');
  assert.throws(()=>begin(store,1,'prompt',context));
});

test('damaged queued history is never transmitted and other tickets can sync',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const dir=mkdtempSync(join(tmpdir(),'lc-outbox-'));
  const file=join(dir,'journal.sqlite');
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const store=journal(file,privateKey,publicKey);
  const db=new DatabaseSync(file);
  t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true});});
  for(const id of [1,2,3,4]) complete(store,begin(store,id,'prompt',context),clear);
  db.exec("UPDATE reviews SET payload='{}' WHERE ticket=1 AND revision=2; DELETE FROM reviews WHERE ticket=2 AND revision=2; UPDATE reviews SET ticket=5 WHERE ticket=3 AND revision=1");
  const sent=[];
  const failed=store.flush(({payload})=>{sent.push(JSON.parse(payload).id);return true;});
  assert.deepEqual(sent,[4,4]);
  assert.deepEqual(store.queue().filter(row=>row.decision!=='quarantined').map(row=>row.id),[4]);
  assert.deepEqual(failed.sort(),[1,2,3,5]);
});

test('private diff inputs and conflicting final observations are rejected',async t=>{
  const {safeDiff}=await import('../scripts/review-engine.mjs');
  assert.throws(()=>safeDiff('contact private'+'@tenant.invalid'));
  assert.throws(()=>safeDiff('path /'+'Users/'+'fixture/private'));
  assert.throws(()=>safeDiff('Bearer '+'Z'.repeat(30)));
  const {publicKey,privateKey,store,step}=fixture(t);
  for(const stage of Object.keys(roles)) step(stage);
  const entries=[];
  store.flush(item=>{entries.push(item);return true;});
  for(const edit of [r=>r.passes.production.testsHash='f'.repeat(64),r=>r.passes.production.summary='conflicting']){
    const row=JSON.parse(entries.at(-1).payload);
    edit(row);
    const payload=JSON.stringify(row);
    assert.throws(()=>recordReview(':memory:',publicKey,{payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')}),/strictly equal/);
  }
});

test('private paths and unexpected reviewer events stop clearance',async()=>{
  const {checkScope}=await import('../scripts/review-engine.mjs');
  const {checkTrace}=await import('../scripts/independent-review.mjs');
  for(const names of ['.env\napp.mjs','a.mjs\n.ssh/config\nb.mjs','a.mjs\n.data/private']) assert.throws(()=>checkScope(names));
  const trace=[{type:'thread.started'},{type:'turn.started'},{type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:JSON.stringify(clear)}},{type:'turn.completed'}];
  const json=rows=>rows.map(e=>JSON.stringify(e)).join('\n');
  assert.deepEqual(checkTrace(json(trace),clear),clear);
  for(const text of [undefined,'','  ','{',JSON.stringify({...clear,decision:'rework'})]){
    const updated=structuredClone(trace);
    updated[2].item.text=text;
    assert.throws(()=>checkTrace(json(updated),clear));
  }
  assert.throws(()=>checkTrace('malformed'));
  assert.throws(()=>checkTrace(json([trace[0],...trace])));
  assert.throws(()=>checkTrace(json([trace[0],trace[2],trace[1],trace[3]])));
  assert.throws(()=>checkTrace(json([trace[0],trace[1],trace[2],trace[2],trace[3]])));
  assert.throws(()=>checkTrace(json(trace.slice(0,-1))));
  for(const item of [{type:'tool_call'},{type:'unknown'},{type:'command_execution'}])
    assert.throws(()=>checkTrace(json([trace[0],{type:'item.completed',item},...trace.slice(1)])));
});

test('quoted credential fields are stopped before serialization and review',async()=>{
  const {safeDiff}=await import('../scripts/review-engine.mjs');
  for(const name of ['password','access_'+'token','access'+'Token','refresh'+'Token','auth'+'Token','apiKey','client_'+'secret','authorization']){
    for(const raw of ['const '+name+' = "synthetic-value"', '{'+name+': "synthetic-value"}']){
      assert.throws(()=>safeDiff(raw));
      assert.throws(()=>sanitize(JSON.stringify({raw})));
    }
    const diff='+'+JSON.stringify({[name]:'synthetic-value'});
    assert.throws(()=>safeDiff(diff),/Redaction/);
    assert.throws(()=>sanitize(JSON.stringify({diff})),/Redaction/);
  }
  for(const field of ['access'+'Token','refresh'+'Token','apiKey','auth'+'Token']){
    for(const value of ['abc','2','"a,b"','"x:y"']){
      for(const line of ['const '+field+'='+value,'{'+field+':'+value+'}']){
        assert.throws(()=>safeDiff(line));
        assert.throws(()=>sanitize(JSON.stringify({line})));
      }
    }
  }
  assert.ok(safeDiff('+{"display":"synthetic"}'));
});

test('raw and serialized multiline diff markers cannot hide credential fields',async()=>{
  const {safeDiff}=await import('../scripts/review-engine.mjs');
  for(const marker of ['+','-',' ']){
    for(const separator of [':','=']){
      for(const value of ['x','"a,b"','"x:y!"']){
        const change=['@@ -1,2 +1,3 @@',marker+'access'+'Token',marker+'  '+separator,marker+value].join('\n');
        assert.throws(()=>safeDiff(change),/Redaction/);
        assert.throws(()=>sanitize(JSON.stringify({change})),/Redaction/);
        assert.ok(safeDiff(change.replace('access'+'Token','color')));
      }
    }
  }
});

test('mixed hunk edits cannot separate sensitive fields from values',async()=>{
  const {safeDiff}=await import('../scripts/review-engine.mjs');
  const name='access'+'Token';
  for(const op of [':','=']) for(const value of ['a','"a,b"','"!:"']){
    for(const change of [
      [' '+name,'- old text','+ '+op,'+ '+value],
      ['-'+name,'+ replacement','- '+op,' '+value],
      ['+'+name,'- deleted text',' '+op,' '+value]
    ]){
      const diff=['@@ -1,2 +1,3 @@',...change].join('\n');
      assert.throws(()=>safeDiff(diff),/Redaction/);
      assert.throws(()=>sanitize(JSON.stringify({diff})),/Redaction/);
      assert.ok(safeDiff(diff.replace(name,'color')));
    }
  }
});

test('standalone sensitive fields cannot cross mixed hunks',async()=>{
  const {safeDiff}=await import('../scripts/review-engine.mjs');
  for(const field of ['password','token','secret']){
    for(const value of ['a','"!:"','"a,b"']){
      for(const op of [':','=']){
        for(const lines of [[' '+field,'- previous','+ '+op+value],['+'+field+op+value],['-'+field+op+value],[' '+field+op+value]]){
          const diff=lines.join('\n');
          assert.throws(()=>safeDiff(diff));
          assert.throws(()=>sanitize(JSON.stringify({diff})));
          assert.ok(safeDiff(diff.replace(field,'color')));
        }
      }
    }
  }
});

test('credential references cannot hide longer sensitive identifiers',async()=>{
  const {safeDiff}=await import('../scripts/review-engine.mjs');
  const assignment='token'+'=credentials.match';
  const raw='+const access'+assignment+'(sample)';
  assert.throws(()=>safeDiff(raw),/Redaction/);
  assert.throws(()=>sanitize(JSON.stringify({raw})),/Redaction/);
  assert.ok(safeDiff('+const label=credentials.match(sample)'));
});
test('ticket processing cannot skip a predecessor or reuse changed evidence',t=>{
  const {store,step}=fixture(t);
  const stages=Object.keys(roles);
  for(const [index,stage] of stages.entries()){
    if(index+1<stages.length) assert.throws(()=>step(stages[index+1]),/Missing independent/);
    if(index>=3) assert.throws(()=>begin(store,1,stage,{...context,sha:'f'.repeat(40)}),/Changed candidate/);
    if(index<5) assert.throws(()=>releaseCheck(store,1,context));
    step(stage);
  }
});
test('ticket release denies individual stale, missing or mismatched controls',t=>{
  const {store,step}=fixture(t);
  for(const stage of Object.keys(roles).slice(0,-1)) step(stage);
  const review=store.read(1);
  for(const field of ['ci','masterSha','artifact','sha']) assert.throws(()=>releaseCheck(store,1,{...context,[field]:''}));
  for(const key of Object.keys(review.passes)){
    const passes={...review.passes};
    delete passes[key];
    assert.throws(()=>releaseCheck({read:()=>({...review,passes})},1,context));
  }
  assert.throws(()=>releaseCheck({read:()=>({...review,time:Date.now()-3600001})},1,context),/Repeat MASTER/);
});
test('fresh MASTER authorization binds exact artifact and commit',t=>{
  const {store,step}=fixture(t);
  for(const stage of Object.keys(roles).slice(0,-1)) step(stage);
  assert.ok(releaseCheck(store,1,context));
  assert.throws(()=>releaseCheck(store,1,{...context,artifact:'e'.repeat(64)}),/Changed candidate/);
  assert.throws(()=>releaseCheck(store,1,{...context,masterSha:'f'.repeat(40)}),/MASTER changed/);
  assert.throws(()=>releaseCheck(store,2,context),/No current MASTER/);
  const stale={...store.read(1),time:Date.now()-3600001};
  assert.throws(()=>releaseCheck({read:()=>stale},1,context),/Repeat MASTER/);
});
