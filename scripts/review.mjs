// Install outside all candidate worktrees. Only this trusted process can persist a verdict.
import {execFileSync} from 'node:child_process';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {userInfo} from 'node:os';
import {createPrivateKey,createPublicKey} from 'node:crypto';
import assert from 'node:assert/strict';
import {begin,invalidate,checkTag,checkText,checkScope,checkSource,complete,journal,hash,releaseCheck,roles,project,safeDiff} from './review-engine.mjs';
import {independentReview} from './independent-review.mjs';
import {checkBaseline} from './production-security-check.mjs';
import {windowAt} from '../delivery-window.mjs';

process.umask(0o077);
const root=join(userInfo().homedir,'.local/share/laundry-center/reviews');
const [command,number,base,sha]=process.argv.slice(2);
const id=Number(number);
function privateFile(path){
  const stats=statSync(path);
  assert(stats.uid===process.getuid() && (stats.mode&0o077)===0,'Private broker permissions required');
}
privateFile(root);
privateFile(join(root,'issuer.pem'));
function transport(){
  const path=join(root,'transport.json');
  privateFile(path);
  return JSON.parse(readFileSync(path,'utf8'));
}
const remote=command=>execFileSync('/usr/bin/ssh',[...transport(),command],{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','ignore']}).trim();
const key=createPrivateKey(readFileSync(join(root,'issuer.pem')));
const store=journal(join(root,'reviews.sqlite'),key,createPublicKey(key));
const git=(...args)=>execFileSync('/usr/bin/git',args,{cwd:join(root,'mirror.git'),
  env:{HOME:root,PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'},maxBuffer:32*1024*1024,timeout:30000});
const text=(...args)=>git(...args).toString().trim();
async function github(path){
  const response=await fetch('https://api.github.com/repos/'+project+path,{redirect:'error',signal:AbortSignal.timeout(15000)});
  assert.equal(response.status,200,'Cannot confirm GitHub evidence');
  return response.json();
}
async function candidate(master){
  assert.equal(text('remote','get-url','origin'),'https://github.com/'+project+'.git');
  for(const rev of [base,sha]) assert.match(rev||'',/^[0-9a-f]{40}$/);
  git('fetch','--quiet','--tags','origin',sha);
  git('merge-base','--is-ancestor',base,sha);
  const names=git('diff','--no-ext-diff','--no-textconv','--no-renames','-z','--name-only',base,sha).toString();
  assert(names.endsWith('\0'),'Incomplete Git file list');
  for(const name of names.slice(0,-1).split('\0')){
    assert(!/[\r\n]/.test(name));
    checkScope(name);
  }
  const diff=git('diff','--no-ext-diff','--no-textconv','--no-color','--no-renames',base,sha).toString();
  assert(!/^Binary files /m.test(diff),'Missing reviewable content');
  const redacted=safeDiff(diff);
  const workflow='.github/workflows/verify.yml';
  assert(git('show',sha+':'+workflow).equals(readFileSync(new URL('../'+workflow,import.meta.url))),'CI definition changed');
  const {workflow_runs:runs}=await github('/actions/workflows/verify.yml/runs?event=push&head_sha='+sha);
  const run=runs.find(r=>r.head_repository?.full_name===project && r.head_sha===sha &&
    (r.head_branch==='main'||(!master&&r.head_branch.startsWith('feature/LC-'+id+'-'))));
  assert.equal(run?.conclusion,'success','Exact commit CI required');
  const branch=await github('/branches/'+encodeURIComponent(run.head_branch));
  const main=branch.name==='main'?branch:await github('/branches/main');
  const live=branch.name==='main'?remote('cat ~/apps/LaundroCat/RELEASE_COMMIT'):null;
  if(command==='production') assert.equal(live,sha);
  checkSource(run.head_repository.full_name,branch,sha,base,main,command==='production'?base:live,id,master);
  const {jobs}=await github('/actions/runs/'+run.id+'/jobs');
  const verify=jobs.find(j=>j.head_sha===sha && j.name==='verify' && j.conclusion==='success');
  assert(verify,'Missing verify job');
  assert.equal(branch.name,run.head_branch);
  const ci=run.html_url+'#'+run.run_attempt;
  const context={sha,base,diffHash:hash(diff),ci};
  let checks;
  const archive=git('archive','--format=tar',sha,'--',':(top,glob)*.mjs','public','data','package.json','package-lock.json','schema.sql','agent-team.json');
  context.artifact=hash(archive);
  if(master){
    context.masterSha=sha;
    for(const name of ['dev','staging','master']){
      const tag='refs/tags/preview-'+name+'-'+sha;
      assert.equal(text('rev-list','-1',tag),sha);
      checkTag(name,sha,context.artifact,text('rev-parse','--verify',tag),text('ls-remote','--refs','origin',tag),
        text('for-each-ref','--format=%(contents)',tag),run.id);
    }
    const observed=remote('set -e; for name in dev staging master; do cd "$HOME/apps/lc-$name"; readlink current; tail -1 deployments.log; done').split('\n');
    for(const [index,name] of ['dev','staging','master'].entries()){
      assert.equal(observed[index*2],'releases/'+sha);
      assert(observed[index*2+1].endsWith(' '+name+' '+sha+' '+context.artifact+' OK'),'Hosted archive mismatch');
    }
    const response=await fetch('https://master.laundry.center/healthz',{redirect:'error',signal:AbortSignal.timeout(15000)});
    assert(response.ok && response.headers.get('x-laundry-build')===sha && response.headers.get('x-laundry-environment')==='master');
    checks=checkBaseline(response.headers,await response.json());
  }
  return {context,diff:redacted,checks,ciSteps:verify.steps.map(s=>[checkText(s.name,300),checkText(s.conclusion,40)])};
}
async function flush(){
  try{
    const failed=store.flush(receipt=>execFileSync('/usr/bin/ssh',[...transport(),
      'cd ~/private/laundry-center-agents/review-recorder && /opt/alt/alt-nodejs24/root/usr/bin/node scripts/record-review.mjs'],
      {input:JSON.stringify(receipt),timeout:15000,stdio:['pipe','pipe','ignore']}).toString().trim()==='recorded');
    if(failed.length) console.error('Recording deferred for',failed.length,'stories');
  }catch{console.error('Recording deferred. Retry with sync.');}
}
let attempted=false;
async function run(){
  if(command==='sync') return;
  if(command==='queue'){console.log(JSON.stringify(store.queue()));return;}
  assert(Number.isSafeInteger(id) && id>0);
  if(command==='status'){
    console.log(JSON.stringify(store.read(id)));
    return;
  }
  assert(windowAt(new Date()),'Outside weekday window');
  attempted=true;
  const master=['master','gate','production'].includes(command);
  if(command==='gate'){
    const {context,checks}=await candidate(true);
    assert(Object.values(checks).every(Boolean),'MASTER baseline failed');
    assert(windowAt(new Date()),'Window ended during verification');
    const receipt=releaseCheck(store,id,context);
    console.log(JSON.stringify({receipt,...context}));
    return;
  }
  assert(Object.hasOwn(roles,command));
  const request=JSON.parse(readFileSync(0,'utf8'));
  const evidence=['prompt','design'].includes(command)?{}:await candidate(master);
  if(command==='production'){
    const deployed=execFileSync('/usr/bin/ssh',[...transport(),'cat ~/apps/LaundroCat/RELEASE_COMMIT'],
      {encoding:'utf8',timeout:15000}).trim();
    assert.equal(deployed,sha,'No matching production release');
    const response=await fetch('https://laundry.center/healthz',{redirect:'error',signal:AbortSignal.timeout(15000)});
    const prod=checkBaseline(response.headers,await response.json());
    evidence.checks={...evidence.checks,response:response.ok,productionBuild:response.headers.get('x-laundry-build')===sha};
    for(const [name,ok] of Object.entries(prod)) evidence.checks['production-'+name]=ok;
  }
  const tests=evidence.diff?checkText(request.tests,8000):undefined;
  const started=begin(store,id,command,{sourceVersion:request.sourceVersion,story:request.story,plan:request.plan,...evidence.context,testsHash:tests&&hash(tests)});
  const failing=Object.entries(evidence.checks||{}).filter(([,v])=>!v).map(([k])=>k);
  const result=failing.length?{decision:'rework',summary:command+' control failure · '+failing.join(', '),
    requirements:'Restore the documented response controls on the affected build and verify them before continuing.',
    retest:'Repeat the trusted health baseline and all affected checks on the corrected build.'}
    : independentReview(command,{story:started.story,priorReviews:started.passes,tests,...evidence});
  const row=complete(store,started,result);
  console.log(JSON.stringify({id,stage:command,revision:row.revision,storyHash:row.storyHash,...result}));
  if(result.decision!=='clear') process.exitCode=2;
}
try{await run();}catch(error){
  if(Number.isSafeInteger(id) && id>0 && attempted && (command==='gate'||Object.hasOwn(roles,command)))
    invalidate(store,id,command==='gate'?'master':command);
  throw error;
}finally{if(command==='sync') await flush();store.close();}
