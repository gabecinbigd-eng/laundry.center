import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openWorkflow} from '../agent-workflow.mjs';
import {run,reserve} from '../scripts/ticket-command.mjs';
import {saveIntake} from '../scripts/ticket-intake.mjs';
import {readFileSync,statSync} from 'node:fs';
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
  const create=input=>run('create',{requestId,...input},{origin,send});
  assert.throws(()=>saveIntake({requestId,need,role:'owner'},board,db));
  const first=create({need});
  assert.equal(first.state,'Suggested Improvement');
  assert.equal(create({need:' '+need}).reused,true);
  assert.equal(create({need,requestId:first.requestId}).id,first.id);
  assert.throws(()=>create({need:'changed',requestId:first.requestId}),/Conflicting/);
  assert.equal(board.history(first.id).length,1);
  const bug={requestId:reserve(dir),sourceRelease:'sample-release',kind:'bug',need:'Heading wraps',impact:'non-core',parentId:'LC-1'};
  assert.equal(create(bug).id,2);
  assert.equal(create(bug).reused,true);
  assert.equal(board.list()[0].parentId,1);
  assert.throws(()=>create({...bug,sourceRelease:undefined}),/Conflicting/);
  assert.equal(board.list().length,2);
});
test('dry runs and invalid input never reach private transport',()=>{
  let calls=0;
  const send=()=>{calls++;return '{}';};
  for(const input of [{need:'Private',tenantId:4},{need:'workspace: private'},{need:'555-555-0100'},{need:'Customer ID: 87'},{need:'person'+'@example.invalid'},
    {need:'unsafe',action:'release'},{need:'bad',role:'ops'},{need:'unsafe',kind:'bug'},{need:'two',requestId:'invalid'}])
    assert.throws(()=>run('create',{requestId:'intake-'+'a'.repeat(64),...input},{origin,send}));
  assert.throws(()=>run('create',{need:'ok'},{origin:'another project',send}));
  assert.equal(run('create',{need:'sample'},{origin,send,dry:true}).dry,true);
  assert.equal(run('next',null,{origin,send,dry:true}).reserved,false);
  assert.throws(()=>run('create',{need:'valid request'},{origin,send}));
  assert.equal(calls,0);
});
test('respect hosted pause and existing dispatch, regular work before bugs',()=>{
  assert.equal(run('next',null,{origin,send:()=> 'Paused'}).stopped,'Paused');
  const window=windowAt(new Date('2026-12-24T12:00:00Z'));
  const blocked={id:1,state:'Blocked'};
  const regular={id:2,state:'Ready for Development',priority:3};
  const bug={id:3,state:'Ready for Development',priority:1,kind:'bug'};
  const wip={id:4,state:'In Development'};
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
  for(const need of ['Tenant ID: 7','person'+'@example.invalid','account: private'])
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
