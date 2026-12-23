import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {checkText} from './review-engine.mjs';
import {openWorkflow} from '../agent-workflow.mjs';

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
    assert(!/\b(?:password|secret|token|credential|api[ _-]?key|authorization|tenant|customer|account|workspace)\s*[:=#]|\b(?:\d[ .()-]?){10,16}\b/i.test(value),'Redaction required');
    body[k]=value;
  }
  assert(body.need,'A description is required');
  body.title??=body.need.split('\n')[0].slice(0,96);
  if(kind==='bug') assert(['core','non-core'].includes(body.impact));
  if(body.parentId){
    assert.match(body.parentId,/^(?:LC-)?[1-9]\d{0,8}$/i);
    body.parentId=body.parentId.replace(/^LC-/i,'');
  }
  const request=input.requestId;
  assert.match(request,/^intake-[a-f0-9]{64}$/);
  return {...body,request};
}

export function saveIntake(input,store,db){
  const body=intake(input);
  if(body.parentId){
    const parent=store.list().find(row=>row.id===Number(body.parentId));
    if(parent?.releaseId) assert.equal(body.sourceRelease,parent.releaseId,'Explicit matching release required');
  }
  function existing(){
    const prior=db.prepare('SELECT ticket,action,payload FROM events WHERE request=?').get(body.request);
    if(!prior) return;
    const fields=JSON.parse(prior.payload);
    const expected={...body};
    delete expected.action;
    delete expected.request;
    if(expected.parentId) expected.parentId=Number(expected.parentId);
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

// Installed private runner only. No role, database path or action supplied by the caller.
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const file=new URL('../../workflow.sqlite',import.meta.url);
  const db=new DatabaseSync(file,{readOnly:true});
  const store=openWorkflow(file.pathname);
  try{
    console.log(JSON.stringify(saveIntake(JSON.parse(readFileSync(0,'utf8')),store,db)));
  }catch{
    console.error('Private intake rejected');
    process.exitCode=1;
  }finally{db.close();store.close();}
}
