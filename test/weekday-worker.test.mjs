import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {actions,openWorkflow} from '../agent-workflow.mjs';
import {fileURLToPath} from 'node:url';

test('hosted assignment honors pause and cutoff and requires signed exact-version submission',t=>{
  const home=mkdtempSync(join(tmpdir(),'lc-schedule-'));
  const root=join(home,'private/laundry-center-agents');
  mkdirSync(root,{recursive:true});
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  writeFileSync(join(root,'implementation.pub'),publicKey.export({type:'spki',format:'pem'}));
  const store=openWorkflow(join(root,'workflow.sqlite'));
  t.after(()=>{store.close();rmSync(home,{recursive:true,force:true});});
  const now=Date.parse('2026-12-24T12:00:00Z');
  function run(cmd,body={},time=now){
    const fake='const Base=Date;globalThis.Date=class extends Base{constructor(...args){super(...(args.length?args:['+time+']))}static now(){return '+time+'}}';
    return spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(fake),
      fileURLToPath(new URL('../scripts/weekday-worker.mjs',import.meta.url)),cmd],
      {env:{HOME:home},encoding:'utf8',input:JSON.stringify(body)});
  }
  assert.match(run('status').stdout,/Paused/);
  store.apply({role:'owner',principal:'owner'},{action:'configure',paused:'0',launch:'',version:0,request:'fixture-open'});
  for(const n of [1,2]) store.apply({role:'owner',principal:'owner'},{action:'suggest',request:'fixture-'+n,title:'fixture',need:'test'});
  assert.match(run('status',{},now+12*3600000).stdout,/Outside/);
  assert.equal(JSON.parse(run('status').stdout).active.id,1);
  let version=1;
  for(const action of ['discover','prioritize','refine','ready','claim']){
    const fields=Object.fromEntries(actions[action][3].split(' ').map(k=>[k,'fixture']));
    const result=run('record',{action,version,ticket:1,...fields,priority:'1'});
    assert.equal(result.status,0,result.stderr);
    version++;
  }
  const payload=JSON.stringify({ticket:1,version,action:'submit',request:'fixture-signed',pr:'fixture',checksPassed:'yes',
    sha:'a'.repeat(40),tests:'fixture',mapping:'fixture',expires:now+30000});
  const signature=sign(null,Buffer.from(payload),privateKey).toString('base64');
  assert.notEqual(run('submit',{payload:payload+' ',signature}).status,0);
  assert.notEqual(run('submit',{payload,signature},now+60000).status,0);
  const result=run('submit',{payload,signature});
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).state,'Ready for Acceptance');
  assert.notEqual(run('submit',{payload,signature}).status,0);
  assert.equal(JSON.parse(run('status').stdout).active,null);
  assert.equal(JSON.parse(run('status',{},now+7*3600000).stdout).active.id,2);
});
