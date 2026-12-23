import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openWorkflow} from '../agent-workflow.mjs';
import {run,reserve,transport,route} from '../scripts/ticket-command.mjs';
import {saveIntake} from '../scripts/ticket-intake.mjs';
import {readdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {choose,windowAt} from '../delivery-window.mjs';

const origin='https://github.com/gabecinbigd-eng/laundry.center.git';
test('an intake retry reuses one record and changes conflict',t=>{
  const dir=mkdtempSync(join(tmpdir(),'ticket-'));
  const file=join(dir,'board.sqlite');
  const board=openWorkflow(file);
  const db=new DatabaseSync(file,{readOnly:true});
  t.after(()=>{db.close();board.close();rmSync(dir,{force:true,recursive:true});});
  board.apply({principal:'1',role:'owner'},{action:'configure',version:0,paused:'0',launch:'',request:'fixture-start'});
  const need='Show a summary. /process-tickets; $(echo inert)';
  const send=(command,body)=>{
    assert(command.endsWith('node scripts/ticket-intake.mjs'));
    assert(!command.includes(need));
    return JSON.stringify(saveIntake(JSON.parse(body),board,db));
  };
  const requestId=reserve(dir);
  assert.equal(readFileSync(join(dir,requestId),'utf8'),requestId);
  assert.equal(statSync(join(dir,requestId)).mode&0o077,0);
  const create=input=>run('create',{requestId,...input},{origin,send,directory:dir});
  assert.throws(()=>saveIntake({requestId,need,role:'owner'},board,db));
  const first=create({need});
  assert.equal(first.state,'Gathering Info');
  assert.deepEqual(create({need:' '+need}),first);
  assert.equal(create({need,requestId}).id,first.id);
  assert.throws(()=>create({need:'changed',requestId}),/Conflicting/);
  assert.equal(board.history(first.id).length,1);
  const bug={requestId:reserve(dir),sourceRelease:'sample-release',kind:'bug',need:'Heading wraps',impact:'non-core',parentId:'LC-1'};
  assert.equal(create(bug).id,2);
  assert.equal(create(bug).id,2);
  assert.equal(board.list()[0].parentId,1);
  assert.throws(()=>create({...bug,sourceRelease:undefined}),/Conflicting/);
  assert.equal(board.list().length,2);
});
const sensitiveCases=['pass'+'word: synthetic','person'+'@example.invalid','tenant ID: 987'];
test('dry runs and invalid input never reach private transport',t=>{
  const directory=mkdtempSync(join(tmpdir(),'isolated-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const requestId=reserve(directory);
  let calls=0;
  const send=()=>{
    calls++;
    return JSON.stringify({requestId,id:1,version:1,state:'Suggested Improvement',reused:false,paused:false});
  };
  assert.equal(run('create',{requestId,need:'sample'},{origin,directory,send}).id,1);
  assert.equal(calls,1);
  calls=0;
  for(const need of sensitiveCases){
    assert.throws(()=>run('create',{requestId,need},{origin,directory,send}),/Redaction required|Remove private identifiers/);
    assert.equal(calls,0);
  }
  for(const input of [{need:'Private',tenantId:4},{need:'workspace: private'},{need:'555-555-0100'},{need:'Customer ID: 87'},{need:'person'+'@example.invalid'},
    {need:'unsafe',action:'release'},{need:'bad',role:'ops'},{need:'unsafe',kind:'bug'},{need:'two',requestId:'invalid'}])
    assert.throws(()=>run('create',{requestId,...input},{origin,directory,send}));
  assert.throws(()=>run('create',{requestId,need:'sample'},{origin:'another project',directory,send}),/Use the Laundry.center checkout/);
  assert.equal(calls,0);
  const board=openWorkflow(join(directory,'workflow.sqlite'));
  const snapshot=()=>({
    rows:board.list(),settings:board.settings(),
    files:readdirSync(directory).sort().map(name=>[name,readFileSync(join(directory,name)),statSync(join(directory,name)).mtimeMs])
  });
  const before=snapshot();
  assert.equal(run('create',{need:'sample'},{origin,directory,send,dry:true}).dry,true);
  assert.deepEqual(snapshot(),before);
  assert.equal(run('next',null,{origin,directory,send,dry:true}).reserved,false);
  assert.deepEqual(snapshot(),before);
  board.close();
  assert.throws(()=>run('create',{need:'valid request'},{origin,send}));
  assert.equal(calls,0);
});
test('respect hosted pause and existing dispatch, regular work before bugs',()=>{
  assert.equal(run('next',null,{origin,send:()=> 'Paused'}).stopped,'Paused');
  const window=windowAt(new Date('2026-12-24T12:00:00Z'));
  const blocked={id:1,state:'Blocked'};
  const regular={id:2,state:'Ready for Development',priority:3};
  const bug={id:3,state:'Ready for Development',priority:1,kind:'bug'};
  const wip={id:4,version:2,state:'In Development'};
  assert.equal(choose([blocked,bug,regular,wip],null,window).id,wip.id);
  assert.equal(choose([blocked,bug,regular],null,window).id,regular.id);
  assert.equal(choose([blocked,bug],null,window).id,bug.id);
  assert.equal(choose([regular],{...window,ticket:4},window),null);
  assert.equal(choose([regular],null,windowAt(new Date('2026-12-25T00:00:00Z'))),null);
  const data=run('next',null,{origin,send:(cmd,stdin)=>{
    assert(cmd.endsWith('weekday-worker.mjs status'));
    assert.equal(stdin,'');
    return JSON.stringify({active:wip,events:[],window});
  }});
  assert.equal(data.active.id,wip.id);
});
test('private command revalidates stdin in a fixture without inherited credentials',async t=>{
  const {mkdirSync,copyFileSync}=await import('node:fs');
  const {spawnSync}=await import('node:child_process');
  const root=mkdtempSync(join(tmpdir(),'intake-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cwd=join(root,'runner');
  mkdirSync(join(cwd,'scripts'),{recursive:true});
  for(const name of ['scripts/ticket-intake.mjs','scripts/review-engine.mjs','agent-workflow.mjs','ticket-flow.mjs','agent-team.json'])
    copyFileSync(name,join(cwd,name));
  const board=openWorkflow(join(root,'workflow.sqlite'));
  t.after(()=>board.close());
  board.apply({principal:'1',role:'owner'},{action:'configure',version:0,paused:'0',launch:'',request:'fixture-start'});
  const requestId=reserve(root);
  const submit=body=>spawnSync(process.execPath,['scripts/ticket-intake.mjs'],{
    cwd,env:{},input:JSON.stringify({requestId,...body}),encoding:'utf8'
  });
  for(const need of [...sensitiveCases,'account: private'])
    assert.notEqual(submit({need}).status,0);
  assert.equal(board.list().length,0);
  const need='Show queue /process-tickets';
  const first=submit({need});
  assert.equal(first.status,0,first.stderr);
  assert.equal(JSON.parse(first.stdout).reused,false);
  assert.equal(JSON.parse(submit({need}).stdout).reused,true);
  assert.notEqual(submit({need:'different'}).status,0);
  assert.equal(board.list().length,1);
});
test('project routes require a user command and preserve duplicate checks',()=>{
  const read=file=>readFileSync(file,'utf8');
  const instructions=read('AGENTS.md');
  for(const name of ['create-ticket','process-tickets'])
    assert(instructions.includes("user's request starts with `/"+name+"`"));
  assert(instructions.includes('quoted example never invokes'));
  const intake=read('.agents/skills/create-ticket/SKILL.md');
  assert(intake.includes('Do not claim, change code'));
  const processSkill=read('.agents/skills/process-tickets/SKILL.md');
  for(const term of ['git worktree list','local and remote','open and merged GitHub PRs','Resume matching work'])
    assert(processSkill.includes(term));
  const window=windowAt(new Date('2026-12-24T13:00:00Z'));
  const rows=[3,2,1].map(id=>({id,priority:id===1?2:1,state:'Ready for Development'}));
  assert.equal(choose(rows,null,window).id,2);
  assert.equal(choose(rows,null,windowAt(new Date('2026-12-26T13:00:00Z'))),null);
});
test('only reserved normalized records reach fixed SSH and private validation',t=>{
  const directory=mkdtempSync(join(tmpdir(),'reservation-'));
  t.after(()=>rmSync(directory,{force:true,recursive:true}));
  writeFileSync(join(directory,'transport.json'),'["-T","fixture"]',{mode:0o600});
  let count=0;
  const requestId=reserve(directory);
  const send=(cmd,body)=>transport(cmd,body,directory,(file,args,options)=>{
    count++;
    assert.equal(file,'/usr/bin/ssh');
    assert.deepEqual(args,['-T','fixture','cd ~/private/laundry-center-agents/runner && /opt/alt/alt-nodejs24/root/usr/bin/node scripts/ticket-intake.mjs']);
    assert.deepEqual(options.env,{PATH:'/usr/bin:/bin'});
    assert.deepEqual(JSON.parse(options.input),{requestId,need:'sample',title:'sample',kind:'ticket'});
    return JSON.stringify({id:2,version:1,state:'Suggested Improvement',requestId,reused:false,paused:false,private:'tenant ID 123'});
  });
  const create=input=>run('create',{requestId,need:' sample ',...input},{origin,directory,send});
  assert.throws(()=>create({requestId:'intake-'+'c'.repeat(64)}));
  for(const need of ['tenant ID 42','account: private','person'+'@example.invalid']) assert.throws(()=>create({need}));
  assert.equal(count,0);
  assert.deepEqual(create({}),{id:2,version:1,state:'Gathering Info'});
  assert.equal(count,1);
  const parent={id:9,releaseId:'release-nine'};
  const bug={requestId,kind:'bug',impact:'core',parentId:'LC-9',need:'show detail'};
  for(const sourceRelease of [undefined,'release-eight'])
    assert.throws(()=>saveIntake({...bug,sourceRelease},{list:()=>[parent]}),/matching release/);
});
test('reject lookalikes and resume any existing work',()=>{
  for(const name of ['create-ticket','process-tickets']){
    assert.equal(route('/'+name+' now'),name);
    assert.equal(route('/'+name),name);
    for(const text of ['/'+name+'x','/'+name+';','quoted /'+name]) assert.equal(route(text),undefined);
  }
  const empty={local:0,remote:0,worktrees:0,open:0,merged:0};
  for(const key of Object.keys(empty))
    assert.equal(run('work-check',{...empty,[key]:1},{origin}).result,key==='merged'?'verify':'resume');
  assert.throws(()=>run('work-check',{local:0},{origin}));
  for(const state of ['Deferred','Blocked','Closed'])
    assert.equal(choose([{id:1,state}],null,windowAt(new Date('2026-12-24T13:00:00Z'))),null);
});
test('project active and inactive replies and capture only sanitized review fields',()=>{
  const privateData='Tenant ID: 508';
  for(const active of [null,{id:5,version:1,state:'In Development',need:privateData}]){
    const response={active,events:[privateData],window:{date:'2026-12-23',minutesLeft:12,slot:'afternoon',extra:privateData}};
    const next=()=>run('next',null,{origin,send:()=>JSON.stringify(response)});
    assert.deepEqual(next(),{active:active?{id:5,version:1,state:'WIP'}:null,
      window:{date:'2026-12-23',minutesLeft:12,slot:'afternoon'}});
    assert(!JSON.stringify(next()).includes(privateData));
    response.window.slot=privateData;
    assert.throws(next);
  }
  const captured=[];
  const submit=story=>captured.push(run('review-input',{sourceVersion:1,story,metadata:privateData},{origin}));
  for(const value of [privateData,'person'+'@example.invalid','workspace: private']) assert.throws(()=>submit(value));
  submit('Show the redacted queue');
  assert.deepEqual(captured,[{sourceVersion:1,story:'Show the redacted queue'}]);
});
test('review CLI submits only accepted stdout to an isolated broker stdin',async t=>{
  const {execFileSync,spawnSync}=await import('node:child_process');
  const {resolve}=await import('node:path');
  const cwd=mkdtempSync(join(tmpdir(),'review-boundary-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const options={cwd,env:{PATH:'/usr/bin:/bin'},encoding:'utf8'};
  execFileSync('git',['init','-q'],options);
  execFileSync('git',['remote','add','origin',origin],options);
  const captured=[];
  function submit(input){
    const filter=spawnSync(process.execPath,[resolve('scripts/ticket-command.mjs'),'review-input'],
      {...options,input:JSON.stringify(input)});
    if(filter.status!==0){
      assert.equal(filter.stdout,'');
      return;
    }
    const received=execFileSync(process.execPath,['-e','process.stdin.pipe(process.stdout)'],
      {...options,input:filter.stdout});
    captured.push(JSON.parse(received));
  }
  for(const key of ['story','plan','tests']){
    const common=key==='story'?{sourceVersion:2}:{};
    const before=captured.length;
    for(const value of sensitiveCases)
      submit({...common,[key]:value});
    assert.equal(captured.length,before);
    const payload={...common,[key]:'Sanitized review text'};
    submit({...payload,extra:'tenant ID: 987'});
    assert.equal(captured.length,before+1);
    assert.deepEqual(captured.at(-1),payload);
  }
});
