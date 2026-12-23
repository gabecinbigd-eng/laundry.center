// Project-only adapter. The transport never consumes ticket text as a command.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,lstatSync} from 'node:fs';
import {userInfo} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {checkText,project} from './review-engine.mjs';

import {intake} from './ticket-intake.mjs';
import {randomBytes} from 'node:crypto';
import {writeFileSync} from 'node:fs';

export function reserve(directory){
  const id='intake-'+randomBytes(32).toString('hex');
  writeFileSync(join(directory,id),id,{mode:0o600,flag:'wx'});
  return id;
}

const runner='cd ~/private/laundry-center-agents/runner && /opt/alt/alt-nodejs24/root/usr/bin/node ';
const create=runner+'scripts/ticket-intake.mjs';

export function route(text){
  return /^\/(create-ticket|process-tickets)(?=\s|$)/.exec(text)?.[1];
}
const root=join(userInfo().homedir,'.local/share/laundry-center/reviews');
function privateData(path){
  const info=lstatSync(path);
  assert(info.isFile() && info.uid===process.getuid() && (info.mode&0o077)===0);
  return readFileSync(path,'utf8');
}
export function transport(command,body,directory=root,execute=execFileSync){
  assert(command===create || command===runner+'scripts/weekday-worker.mjs status');
  const args=JSON.parse(privateData(join(directory,'transport.json')));
  return execute('/usr/bin/ssh',[...args,command],{input:body,env:{PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:30000,stdio:['pipe','pipe','ignore']}).trim();
}

export function run(action,input,{origin,dry=false,send=transport,directory=root}){
  assert.equal(origin,'https://github.com/'+project+'.git','Use the Laundry.center checkout');
  if(action==='work-check'){
    const keys=['worktrees','local','remote','open','merged'];
    for(const k of keys) assert(Number.isSafeInteger(input[k])&&input[k]>=0);
    return {result:input.merged?'verify':keys.some(k=>input[k])?'resume':'new'};
  }
  if(action==='new-id'){
    assert(!dry);
    return {requestId:reserve(directory)};
  }
  if(action==='create'){
    const body=intake(dry?{...input,requestId:'intake-'+'0'.repeat(64)}:input);
    if(dry) return {dry:true,action:body.action,requestId:body.request};
    const {request,action:operation,...fields}=body;
    assert.equal(privateData(join(directory,request)),request);
    const normalized={requestId:request,kind:operation==='bug'?'bug':'ticket',...fields};
    return JSON.parse(send(create,JSON.stringify(normalized)));
  }
  assert.equal(action,'next');
  if(dry) return {dry:true,reserved:false};
  const result=send(runner+'scripts/weekday-worker.mjs status','');
  if(['Paused','Outside Central weekday hours'].includes(result)) return {stopped:result};
  const {window,active,events}=JSON.parse(result);
  if(!active) return {window,active:null};
  const data={window,active,events};
  checkText(JSON.stringify(data),100000);
  return data;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const [action,mode,...rest]=process.argv.slice(2);
    assert(!rest.length && (mode===undefined||mode==='--dry-run'));
    const origin=execFileSync('/usr/bin/git',['remote','get-url','origin'],{encoding:'utf8'}).trim();
    const input=['create','work-check'].includes(action)?JSON.parse(readFileSync(0,'utf8')):undefined;
    console.log(JSON.stringify(run(action,input,{origin,dry:mode==='--dry-run'})));
  }catch{
    console.error('Ticket command failed. Check project, redaction, workflow availability and existing request before retrying.');
    process.exitCode=1;
  }
}
