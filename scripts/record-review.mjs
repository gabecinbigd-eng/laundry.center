// Private SSH sink. It can replay a signed decision into ticket history, never issue one.
import {verify} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {hash,roles,states,pendingStates,checkText,project,sanitize,validateResult} from './review-engine.mjs';

export function recordReview(file,key,{payload,signature}){
  assert(verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')),'Invalid review signature');
  const event=JSON.parse(payload);
  const {id,revision,role,stage,decision,request,state,story}=event;
  assert(event.project===project && Number.isSafeInteger(id) && id>0 && Number.isSafeInteger(revision));
  assert(typeof stage==='string' && Object.hasOwn(roles,stage) && roles[stage]===role && ['clear','pending','rework'].includes(decision));
  const keys=['sourceVersion','story','storyHash','passes','stage','role','decision','corrections','context','state',
    'previous','project','id','revision','request','time','summary','requirements','retest'];
  assert(Object.keys(event).every(k=>keys.includes(k)),'Unexpected signed field');
  assert(Number.isSafeInteger(event.sourceVersion)&&event.sourceVersion>0);
  assert.equal(hash(story),event.storyHash);
  checkText(story,64000);
  assert.match(request,/^[0-9a-f-]{36}$/);
  assert(Number.isSafeInteger(event.time) && event.time>0 && event.time<=Date.now()+300000);
  if(event.corrections!==undefined) checkText(event.corrections,64000);
  if(decision==='pending'){
    assert.equal(state,pendingStates[stage]);
    for(const key of ['summary','requirements','retest']) assert(!Object.hasOwn(event,key));
  }
  if(decision!=='pending'){
    const {summary,requirements,retest}=event;
    validateResult({decision,summary,requirements,retest});
    assert.equal(state,decision==='clear'?states[stage]:'Blocked');
  }
  for(const value of [event.context,event.passes]) assert(value!==null && typeof value==='object' && !Array.isArray(value),'Invalid review object');
  const stages=Object.keys(roles);
  const required=step=>['prompt','design'].includes(step)?[]:[
    'sha','base','diffHash','ci','artifact','testsHash',...(['master','production'].includes(step)?['masterSha']:[])];
  function checkBinding(step,value){
    for(const k of required(step)){
      if(k==='ci') checkText(value.ci,300);
      else assert.match(value[k],['sha','base','masterSha'].includes(k)?/^[a-f0-9]{40}$/:/^[a-f0-9]{64}$/);
    }
    if(value.masterSha) assert.equal(value.masterSha,value.sha);
    const code=event.passes.code;
    if(code && required(step).length){
      for(const k of required('code')){
        if(step!=='production'||k!=='testsHash') assert.equal(code[k],value[k]);
      }
    }
  }
  if(decision!=='rework'||Object.keys(event.context).length){
    assert.deepEqual(Object.keys(event.context).sort(),required(stage).sort());
    checkBinding(stage,event.context);
  }
  assert.deepEqual(Object.keys(event.passes),decision==='rework'?[]:stages.slice(0,stages.indexOf(stage)+Number(decision==='clear')));
  for(const [step,pass] of Object.entries(event.passes)){
    const {summary,requirements,retest}=pass;
    validateResult({decision:'clear',summary,requirements,retest});
    assert(Number.isSafeInteger(pass.time) && pass.time<=event.time);
    if(step==='prompt'){
      assert.equal(hash(pass.story),pass.storyHash);
      if(stage==='prompt') assert.equal(pass.story,event.story);
      else assert(event.story.startsWith(pass.story+'\n\nDevelopment plan\n'));
    }
    else assert.equal(pass.storyHash,event.storyHash);
    const keys=['summary','requirements','retest','time','storyHash',...required(step)];
    if(step==='prompt') keys.push('story');
    assert.deepEqual(Object.keys(pass).sort(),keys.sort());
    checkBinding(step,pass);
    if(step===stage){
      for(const name of [...required(step),'summary','requirements','retest'])
        assert.equal(pass[name],required(step).includes(name)?event.context[name]:event[name]);
    }
  }
  const db=new DatabaseSync(file);
  try{
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    const duplicate=db.prepare('SELECT payload FROM events WHERE request=?').get(request);
    if(duplicate){
      assert.equal(JSON.parse(duplicate.payload).receipt,hash(payload));
      return true;
    }
    const row=db.prepare('SELECT snapshot FROM events WHERE ticket=? ORDER BY version DESC LIMIT 1').get(id);
    assert(row,'Unknown ticket');
    const old=JSON.parse(row.snapshot);
    assert.equal(revision,(old.reviewRevision||0)+1,'Unordered receipt');
    if(old.reviewRevision){
      if(decision==='rework' && Object.keys(event.context).length){
        assert(old.reviewStage===stage && old.reviewDecision==='pending');
        assert.equal(old.reviewContext,hash(JSON.stringify(event.context)));
      }
      if(decision==='clear'){
        assert(old.reviewStage===stage && old.reviewDecision==='pending');
        assert.equal(old.reviewStoryHash,event.storyHash);
        assert.equal(old.reviewContext,hash(JSON.stringify(event.context)));
      }
      for(const [name,pass] of Object.entries(event.passes)){
        if(name!==stage) assert.equal(old.reviewBindings[name],hash(JSON.stringify(pass)),'Changed prior evidence');
      }
      if(stage==='prompt'&&decision==='pending') assert(event.sourceVersion>old.sourceVersion);
      else assert.equal(event.sourceVersion,old.sourceVersion);
      const earlier=db.prepare('SELECT payload FROM events WHERE ticket=? AND version=?').get(id,old.version);
      assert.equal(JSON.parse(earlier.payload).receipt,event.previous,'Intervening story event. Reconcile before retrying.');
    }else{
      assert(stage==='prompt'&&decision==='pending');
      assert.equal(event.previous,'');
      assert.equal(event.sourceVersion,old.version,'Stale ticket projection');
    }
    const fields={stage,decision,receipt:hash(payload),storyHash:event.storyHash,...event.context};
    if(decision!=='pending'){
      for(const name of ['summary','requirements','retest']) fields[name]=sanitize(event[name],1600);
    }
    const next={...old,version:old.version+1,state,sourceVersion:event.sourceVersion,reviewRevision:revision,
      prompt:decision==='rework'?[old.prompt||old.need,fields.requirements,fields.retest].filter(Boolean).join('\n'):old.prompt,
      reviewBindings:Object.fromEntries(Object.entries(event.passes).map(([name,pass])=>[name,hash(JSON.stringify(pass))])),
      reviewContext:hash(JSON.stringify(event.context)),reviewStoryHash:event.storyHash,
      automated:true,reviewStage:stage,reviewDecision:decision};
    if(decision==='rework'){
      Object.assign(next,{reason:fields.summary,dependency:fields.requirements,responsible:'John / Tom · automatic rework'});
    }else{
      for(const k of ['reason','dependency','responsible']) delete next[k];
    }
    if(stage==='production') Object.assign(next,{releaseId:event.context.sha,artifact:event.context.artifact});
    if(!event.passes.prompt){
      for(const k of ['screenedBy','risk','safeguards']) delete next[k];
    }else{
      Object.assign(next,{screenedBy:'agent/sec',risk:event.passes.prompt.summary,safeguards:event.passes.prompt.requirements});
    }
    for(const k of ['sha','product','qa','masterReviewer','masterSha','outcome','reviewedArtifact']) delete next[k];
    if(event.passes.code) next.sha=event.passes.code.sha;
    if(event.passes.product) next.product='agent/pdm';
    if(event.passes.qa) next.qa='agent/qa';
    if(event.passes.master) Object.assign(next,{masterReviewer:'agent/sec',masterSha:event.context.masterSha,
      outcome:event.passes.master.summary,reviewedArtifact:event.passes.master.artifact});
    db.prepare('INSERT INTO events(ticket,version,request,principal,role,action,payload,snapshot) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,next.version,request,'agent/'+role,role,decision==='rework'?'block':'review',JSON.stringify(fields),JSON.stringify(next));
    db.exec('COMMIT');
    return true;
  }finally{db.close();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=join(homedir(),'private/laundry-center-agents');
  recordReview(join(root,'workflow.sqlite'),readFileSync(join(root,'review.pub')),JSON.parse(readFileSync(0,'utf8')));
  console.log('recorded');
}
