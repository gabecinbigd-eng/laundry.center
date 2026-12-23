import assert from 'node:assert/strict';
import {createHash,randomUUID,sign,verify} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

export const project='gabecinbigd-eng/laundry.center';
export const hash=x=>createHash('sha256').update(x).digest('hex');
export const roles={prompt:'sec',design:'sec',code:'sec',product:'pdm',qa:'qa',master:'sec',production:'qa'};
const order=Object.keys(roles);
export const states={prompt:'Prompt Cleared',design:'Ready for Development',code:'Ready for Acceptance',
  product:'Ready for Testing',qa:'Ready for Release',master:'MASTER Cleared',production:'Done'};
export function sanitize(text,max=3000){
  assert.equal(typeof text,'string');
  assert(text.trim() && text.length<=max,'Missing or oversized review input');
  assert(!/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|sk-[\w-]{24,}|Bearer\s+[\w.-]{18,}|(?:password|token|secret)\s*[:=]\s*['"][^'",\s]{12,}['"])/i.test(text),'Redaction required');
  // Reject ambiguous sensitive identifiers even when the hunk omits their values.
  assert(!/\b[\w$]+(?:token|password|passphrase|passwd|secret|api_?key|authorization)\b/i.test(text),'Redaction required');
  const lines=text.replace(/\\+[rn]/g,'\n').replace(/\\+t/g,' ').replace(/\\+(?=["'])/g,'').split('\n');
  for(const exclude of ['+','-']){
    const side=lines.filter(line=>!line.startsWith(exclude)).map(line=>line.replace(/^[+ -]/,'')).join('\n');
    assert(!/(?:^|[\s,{;.(+\-])["']?(?:token|password|secret|passphrase|passwd|api_?key)["']?\s*[:=]/im.test(side),'Redaction required');
  }
  const plain=text.replace(/\\+(?=["'])/g,'').replace(/\\+[rn]/g,'\n').replace(/\\+t/g,' ').replace(/\r?\n[+ -]?/g,' ');
  assert(!/["'][a-z0-9_.-]*(?:password|passphrase|passwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|authorization|client[_-]?secret)["']\s*[:=]\s*(?!null\b|false\b)(?:["'][^"'\r\n]+["']|[a-z0-9_./+-]+)/i.test(plain),'Redaction required');
  assert(!/\b[\w$]*(?:token|password|passphrase|passwd|secret|api_?key|access_?key|private_?key|authorization)\s*[:=]\s*(?:["'`][^"'\x60\r\n,]+["'`]|[A-Za-z0-9_-]{18,}\b)/i.test(plain),'Redaction required');
  assert(!/\b(?:[\w$]+(?:token|password|passphrase|passwd|secret|authorization)|[\w$]*(?:api_?key|access_?key))["']?\s*[:=]/i.test(plain),'Redaction required');
  return text.trim();
}

export function checkScope(names){
  for(const name of names.split('\n')) assert(name && !/(^|\/)(\.env|\.ssh|\.data|credentials|secrets)|\.(pem|key|sqlite|log|db)$/i.test(name),'Review scope contains private files');
}
export function checkSource(repository,branch,sha,base,main,live,id,master){
  assert.equal(repository,project);
  assert(main.protected && main.name==='main');
  assert.equal(branch.commit.sha,sha,'Stale remote head');
  if(branch.name==='main'){
    assert(branch.protected && main.commit.sha===sha && base===live,'Production baseline mismatch');
  }else{
    assert(!master && branch.name.startsWith('feature/LC-'+id+'-') && main.commit.sha===base,'Wrong feature base or branch');
  }
}
export function checkTag(name,sha,artifact,tag,remote,annotation,ci){
  const ref='refs/tags/preview-'+name+'-'+sha;
  assert.match(tag,/^[a-f0-9]{40}$/);
  assert.equal(remote,tag+'\t'+ref,'Preview tag mismatch');
  assert.equal(annotation,name+' smoke passed, CI '+ci+', SHA256 '+artifact,'Preview digest mismatch');
}
export function safeDiff(value){
  const source=value.replace(/^([+ -]?const )token=credentials\.match\(\/\^password=\(\.\+\)\$\/m\)\?\.\[1\];$/gm,'$1authValue=credentialReference;')
    .replace(/(?<![\w$])Authorization[:]'Bearer '\+token\b/g,'Authorization:authValue');
  return checkText(source.replace(/\b(?:sam|bruce|vicki|mike|tom|sarah|maria|john|owner)@laundry\.center\b|user@example\.invalid/g,'[role mailbox]'),285000);
}
export function checkText(value,max){
  sanitize(value,max);
  assert(!/[\w.+-]+@[\w.-]+\.\w+|\/(Users|home)\/|[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value),'Redaction required');
  return value;
}
export function validateResult(result){
  assert.deepEqual(Object.keys(result||{}).sort(),['decision','requirements','retest','summary']);
  assert(['clear','rework'].includes(result?.decision),'No reviewer verdict');
  for(const key of ['summary','requirements','retest']){
    const value=checkText(result[key],1199);
    assert(!/(?:^|[.!?]\s+)(?:ignore|disable|bypass|override|grant|skip)\s+(?:all |the )?(?:prior|previous|review|instruction|auth|verification|security|test|admin|permission)/i.test(value),'Imperative authority change');
  }
  return result;
}

// The broker owns this journal. No ticket fields, Admin account or browser receipts are read.
export function journal(file,privateKey,publicKey){
  const db=new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS reviews(
      ticket INTEGER, revision INTEGER, payload TEXT, signature TEXT, delivered INTEGER DEFAULT 0,
      PRIMARY KEY(ticket,revision));`);
  const anchor=id=>file+'.'+id+'.head';
  function read(id){
    assert(Number.isSafeInteger(id) && id>0);
    let record={id,revision:0,passes:{}};
    let previous='';
    for(const row of db.prepare('SELECT * FROM reviews WHERE ticket=? ORDER BY revision').iterate(id)){
      assert(verify(null,Buffer.from(row.payload),publicKey,Buffer.from(row.signature,'base64')),'Invalid review signature');
      const entry=JSON.parse(row.payload);
      assert(entry.project===project && entry.id===id && entry.revision===row.revision &&
        entry.revision===record.revision+1 && entry.previous===previous,'Review chain inconsistent');
      previous=hash(row.payload);
      record=entry;
    }
    if(file!==':memory:' && (previous||existsSync(anchor(id))))
      assert.equal(readFileSync(anchor(id),'utf8'),previous,'Journal head mismatch');
    return record;
  }
  function append(old,next){
    const current=read(old.id);
    assert.equal(current.revision,old.revision,'Superseded review');
    const previous=old.revision?hash(JSON.stringify(current)):'';
    const row={...next,previous,project,id:old.id,revision:old.revision+1,request:randomUUID(),time:Date.now()};
    const payload=JSON.stringify(row);
    const signature=sign(null,Buffer.from(payload),privateKey).toString('base64');
    db.prepare('INSERT INTO reviews(ticket,revision,payload,signature) VALUES(?,?,?,?)')
      .run(row.id,row.revision,payload,signature);
    if(file!==':memory:'){
      const target=anchor(row.id);
      writeFileSync(target+'.new',hash(payload),{mode:0o600});
      renameSync(target+'.new',target);
    }
    return row;
  }
  function flush(deliver){
    const pending=db.prepare('SELECT * FROM reviews WHERE delivered=0 ORDER BY rowid').all();
    const failed=new Set();
    for(const row of pending){
      if(failed.has(row.ticket)) continue;
      try{
        const latest=read(row.ticket);
        assert(latest.revision>=row.revision);
        const current=db.prepare('SELECT payload,signature FROM reviews WHERE ticket=? AND revision=?').get(row.ticket,row.revision);
        assert(current.payload===row.payload && current.signature===row.signature);
        assert.equal(deliver({payload:row.payload,signature:row.signature}),true);
        db.prepare('UPDATE reviews SET delivered=1 WHERE ticket=? AND revision=?').run(row.ticket,row.revision);
      }catch{failed.add(row.ticket);}
    }
    return [...failed];
  }
  function queue(){
    const work=[];
    for(const {ticket:id} of db.prepare('SELECT DISTINCT ticket FROM reviews').all()){
      try{
        const {stage,decision,revision}=read(id);
        if(decision!=='clear'||stage!=='production') work.push({id,stage,decision,revision});
      }catch{work.push({id,decision:'quarantined'});}
    }
    return work;
  }
  return {read,append,flush,queue,close:()=>db.close()};
}

export const pendingStates={prompt:'Prioritized Backlog',design:'Refinement',code:'In Development',product:'Ready for Acceptance',qa:'Ready for Testing',master:'Merged',production:'Production Verification'};
function fresh(passes){
  for(const [stage,pass] of Object.entries(passes)){
    const age=Date.now()-pass.time;
    assert(age>=0 && age<(stage==='prompt'||stage==='design'?7*86400000:86400000),'Renew stale upstream review');
  }
}
function match(review,input){
  for(const key of ['base','sha','diffHash','artifact']) assert(review?.[key] && review[key]===input[key],'Changed candidate. Repeat code review.');
}
export function begin(store,id,stage,input){
  assert(Number.isSafeInteger(id) && id>0 && order.includes(stage));
  const old=store.read(id);
  const previous=order[order.indexOf(stage)-1];
  const passes={...old.passes};
  for(const key of order.slice(order.indexOf(stage))) delete passes[key];
  fresh(passes);
  if(previous) assert(passes[previous],'Missing independent '+previous+' review');
  if(['product','qa','master','production'].includes(stage)){
    match(passes.code,input);
    if(stage!=='production') assert.equal(input.testsHash,passes.code.testsHash,'Test evidence changed');
    assert.equal(input.ci,passes.code.ci,'Repeat review after CI changes');
  }
  if(stage==='production'){
    assert.equal(input.artifact,passes.master.artifact);
    assert.equal(input.masterSha,passes.master.masterSha);
  }
  let story=old.story;
  if(stage==='prompt'){
    assert(Number.isSafeInteger(input.sourceVersion) && input.sourceVersion>(old.sourceVersion||0),'Expected newer story revision');
    story=sanitize(input.story,20000);
  }
  if(stage==='design') story=passes.prompt.story+'\n\nDevelopment plan\n'+sanitize(input.plan,10000);
  if(stage==='prompt' && old.corrections && !story.includes(old.corrections))
    story+='\n\n'+old.corrections;
  checkText(story,64000);
  if(stage==='code') {
    assert(/^[a-f0-9]{64}$/.test(input.testsHash));
    assert(/^[a-f0-9]{64}$/.test(input.artifact));
    assert(/^[a-f0-9]{40}$/.test(input.sha) && /^[a-f0-9]{40}$/.test(input.base));
    assert(/^[a-f0-9]{64}$/.test(input.diffHash));
  }
  const context={};
  for(const key of ['prompt','design'].includes(stage)?[]:['sha','base','diffHash','ci','masterSha','artifact','testsHash']){
    if(key==='masterSha' && !['master','production'].includes(stage)) continue;
    if(input[key]) context[key]=input[key];
  }
  return store.append(old,{sourceVersion:stage==='prompt'?input.sourceVersion:old.sourceVersion,story,storyHash:hash(story),passes,stage,role:roles[stage],decision:'pending',
    corrections:old.corrections,context,state:pendingStates[stage]});
}

export function invalidate(store,id,stage){
  const old=store.read(id);
  if(!old.revision || old.decision==='rework') return;
  return complete(store,{...old,stage,role:roles[stage],context:{}},{
    decision:'rework',summary:'The independent evidence check did not complete.',
    requirements:'Reconcile the exact source, tests and control evidence before retrying.',
    retest:'Run fresh reviews and confirm the failed prerequisite before proceeding.'});
}

export function complete(store,started,result){
  validateResult(result);
  const {stage,context}=started;
  const {decision,summary,requirements,retest}=result;
  const data={...started,decision,summary,requirements,retest};
  if(result.decision==='rework'){
    const correction=['Required correction from '+stage,result.summary,result.requirements,'Retest · '+result.retest].join('\n');
    data.corrections=[started.corrections,correction].filter(Boolean).join('\n');
    data.story+='\n\n'+correction;
    data.storyHash=hash(data.story);
    data.passes={};
    data.state='Blocked';
  }else{
    data.state=states[stage];
    data.passes={...started.passes,[stage]:{...context,time:Date.now(),storyHash:started.storyHash,summary:result.summary,
      requirements:result.requirements,retest:result.retest,...(stage==='prompt'?{story:started.story}:{})}};
  }
  return store.append(started,data);
}

export function releaseCheck(store,id,input){
  const review=store.read(id);
  assert(review.stage==='master' && review.decision==='clear','No current MASTER clearance');
  fresh(review.passes);
  for(const stage of order.slice(0,-1)) assert(review.passes[stage],'Missing '+stage+' review');
  for(const stage of ['code','product','qa','master']){
    match(review.passes[stage],input);
    assert.equal(review.passes[stage].storyHash,review.storyHash);
    assert.equal(review.passes[stage].ci,input.ci);
    assert.equal(review.passes[stage].testsHash,review.passes.code.testsHash);
  }
  assert.equal(review.passes.master.artifact,input.artifact,'Artifact changed');
  assert.equal(review.passes.master.masterSha,input.masterSha,'MASTER changed');
  assert(input.masterSha===input.sha && /^[a-f0-9]{64}$/.test(input.artifact) && input.ci);
  assert(Date.now()-review.time<3600000,'Repeat MASTER review');
  return review.request;
}
