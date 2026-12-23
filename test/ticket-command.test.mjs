import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openWorkflow} from '../agent-workflow.mjs';
import {run,saveIntake} from '../scripts/ticket-command.mjs';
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
    assert(!command.includes(need));
    return JSON.stringify(saveIntake(JSON.parse(body),board,db));
  };
  const create=input=>run('create',input,{origin,send});
  const first=create({need});
  assert.equal(first.state,'Suggested Improvement');
  assert.equal(create({need:' '+need}).reused,true);
  assert.equal(create({need,requestId:first.requestId}).id,first.id);
  assert.throws(()=>create({need:'changed',requestId:first.requestId}),/Conflicting/);
  assert.equal(board.history(first.id).length,1);
  const bug={kind:'bug',need:'Heading wraps',impact:'non-core',parentId:'LC-1'};
  assert.equal(create(bug).id,2);
  assert.equal(create(bug).reused,true);
  assert.equal(board.list()[0].parentId,1);
  assert.equal(board.list().length,2);
});
test('dry runs and invalid input never reach private transport',()=>{
  let calls=0;
  const send=()=>{calls++;return '{}';};
  for(const input of [{need:'Private',tenantId:4},{need:'Customer ID: 87'},{need:'person'+'@example.invalid'},
    {need:'unsafe',action:'release'},{need:'bad',role:'ops'},{need:'unsafe',kind:'bug'},{need:'two',requestId:'invalid'}])
    assert.throws(()=>run('create',input,{origin,send}));
  assert.throws(()=>run('create',{need:'ok'},{origin:'another project',send}));
  assert.equal(run('create',{need:'sample'},{origin,send,dry:true}).dry,true);
  assert.equal(run('next',null,{origin,send,dry:true}).reserved,false);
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
