// Project-only adapter. The transport never consumes ticket text as a command.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,statSync} from 'node:fs';
import {userInfo} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {hash,checkText,project} from './review-engine.mjs';

export function intake(input){
  assert(input && typeof input==='object' && !Array.isArray(input));
  const kind=input.kind??'ticket';
  assert(['ticket','bug'].includes(kind));
  const keys=['need','title'];
  if(kind==='bug') keys.push('impact','parentId','sourceRelease','reproduction');
  assert(Object.keys(input).every(k=>[...keys,'kind','requestId'].includes(k)),'Unexpected intake field');
  const body={action:kind==='bug'?'bug':'suggest'};
  for(const k of keys){
    if(input[k]===undefined) continue;
    const value=checkText(input[k],3000).trim();
    assert(value && !/\b(?:tenant|customer|account|workspace|user)[ _-]?(?:id|number|#)\s*[:=]?\s*\w+/i.test(value),'Remove private identifiers');
    body[k]=value;
  }
  assert(body.need,'A description is required');
  body.title??=body.need.split('\n')[0].slice(0,96);
  if(kind==='bug') assert(['core','non-core'].includes(body.impact));
  if(body.parentId){
    assert.match(body.parentId,/^(?:LC-)?[1-9]\d{0,8}$/i);
    body.parentId=body.parentId.replace(/^LC-/i,'');
  }
  const request=input.requestId??'intake-'+hash(JSON.stringify(body));
  assert.match(request,/^intake-[a-f0-9]{64}$/);
  return {...body,request};
}

// This function uses only its arguments and built-ins so the same handler runs in fixture tests and on the private host.
export function saveIntake(body,store,db){
  function existing(){
    const prior=db.prepare('SELECT ticket,action,payload FROM events WHERE request=?').get(body.request);
    if(!prior) return;
    const fields=JSON.parse(prior.payload);
    const expected={...body};
    delete expected.action;
    delete expected.request;
    if(expected.parentId) expected.parentId=Number(expected.parentId);
    if(expected.parentId && !expected.sourceRelease) delete fields.sourceRelease;
    if(prior.action!==body.action || Object.keys(expected).length!==Object.keys(fields).length ||
       Object.keys(expected).some(k=>expected[k]!==fields[k])) throw Error('Conflicting intake request');
    return store.list().find(t=>t.id===prior.ticket);
  }
  let row=existing();
  let reused=Boolean(row);
  if(!row){
    try{row=store.apply({role:'po',principal:'agent/po'},body);}
    catch(error){
      if(error.message!=='Duplicate request') throw error;
      row=existing();
      if(!row) throw error;
      reused=true;
    }
  }
  return {id:row.id,version:row.version,state:row.state,requestId:body.request,reused,paused:Boolean(store.settings().paused)};
}

const runner='cd ~/private/laundry-center-agents/runner && /opt/alt/alt-nodejs24/root/usr/bin/node ';
const receiver=[
  'import {DatabaseSync} from "node:sqlite";',
  'import {readFileSync} from "node:fs";',
  'import {openWorkflow} from "./agent-workflow.mjs";',
  'const file="../workflow.sqlite",store=openWorkflow(file),db=new DatabaseSync(file,{readOnly:true});',
  'const save='+saveIntake.toString()+';',
  'try{console.log(JSON.stringify(save(JSON.parse(readFileSync(0,"utf8")),store,db)));}finally{db.close();store.close();}'
].join('\n');
const create=runner+"--input-type=module -e '"+receiver.replaceAll("'","'\\''")+"'";

function transport(command,body){
  const path=join(userInfo().homedir,'.local/share/laundry-center/reviews/transport.json');
  const info=statSync(path);
  assert(info.uid===process.getuid() && (info.mode&0o077)===0);
  const args=JSON.parse(readFileSync(path,'utf8'));
  return execFileSync('/usr/bin/ssh',[...args,command],{input:body,encoding:'utf8',timeout:30000,stdio:['pipe','pipe','ignore']}).trim();
}

export function run(action,input,{origin,dry=false,send=transport}){
  assert.equal(origin,'https://github.com/'+project+'.git','Use the Laundry.center checkout');
  if(action==='create'){
    const body=intake(input);
    if(dry) return {dry:true,action:body.action,requestId:body.request};
    return JSON.parse(send(create,JSON.stringify(body)));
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
    const input=action==='create'?JSON.parse(readFileSync(0,'utf8')):undefined;
    console.log(JSON.stringify(run(action,input,{origin,dry:mode==='--dry-run'})));
  }catch{
    console.error('Ticket command failed. Check project, redaction, workflow availability and existing request before retrying.');
    process.exitCode=1;
  }
}
