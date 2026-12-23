import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {hash} from '../scripts/review-engine.mjs';

// Synthetic providers only. The installed executable has no fixture switches.
test('CLI checks a full isolated release despite a ticket outage, then invalidates failed preview evidence',t=>{
  const home=mkdtempSync(join(tmpdir(),'lc-broker-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const dir=join(home,'.local/share/laundry-center/reviews');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const {privateKey}=generateKeyPairSync('ed25519');
  for(const [file,data] of Object.entries({'issuer.pem':privateKey.export({format:'pem',type:'pkcs8'}),
    codex:'fixture','codex.sha256':hash('fixture')}))
    writeFileSync(join(dir,file),data,{mode:0o600});
  const workflow=new URL('../.github/workflows/verify.yml',import.meta.url).href;
  const mocks=`
    import child from 'node:child_process';
    import os from 'node:os';
    import assert from 'node:assert/strict';
    import {readFileSync,writeFileSync} from 'node:fs';
    import {syncBuiltinESMExports} from 'node:module';
    const home=${JSON.stringify(home)},sha='a'.repeat(40),base='b'.repeat(40);
    const artifact='${hash('archive')}',project='gabecinbigd-eng/laundry.center';
    const Real=Date;let now=Date.parse('2026-12-23T16:00:00Z');
    globalThis.Date=class extends Real{constructor(...a){super(...(a.length?a:[now]))}static now(){return now;}};
    os.userInfo=()=>({homedir:home});
    child.spawnSync=(exe,args,opts)=>{
      if(process.env.PRIVATE) throw Error('Invoked with unredacted evidence');
      assert.equal(exe,home+'/.local/share/laundry-center/reviews/codex');
      assert.deepEqual(Object.keys(opts.env).sort(),['HOME','LANG','PATH','TMPDIR']);
      for(const flag of ['--ephemeral','--ignore-user-config','read-only','disabled']) assert(args.includes(flag));
      for(const flag of ['apps','plugins','unified_exec','shell_tool','multi_agent']) assert.equal(args[args.indexOf(flag)-1],'--disable');
      if(process.argv[2]==='code') assert(opts.input.includes('fixture diff'));
      const verdict={decision:'clear',summary:'fixture',requirements:'required',retest:'retest'};
      writeFileSync(opts.cwd+'/decision.json',JSON.stringify(verdict));
      if(process.env.CONFLICT) verdict.decision='rework';
      assert(args.includes('--no-subagents'));
      for(const flag of ['view_image','code_mode_host','image_generation']) assert.equal(args[args.indexOf(flag)-1],'--disable');
      return {status:0,stdout:[{type:'thread.started'},{type:'turn.started'},{type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:JSON.stringify(verdict)}},{type:'turn.completed'}].map(e=>JSON.stringify(e)).join('\\n')};
    };
    child.execFileSync=(bin,args)=>{
      if(bin==='/usr/bin/ssh'){
        if(args.at(-1).includes('record-review')) throw Error('Offline');
        if(args.at(-1).includes('RELEASE_COMMIT')) return process.argv[2]==='production'?sha:base;
        return ['dev','staging','master'].flatMap(n=>['releases/'+sha,'date '+n+' '+sha+' '+artifact+' OK']).join('\\n');
      }
      assert.equal(bin,'/usr/bin/git');
      if(args[0]==='show')return readFileSync(new URL('${workflow}'));
      return Buffer.from(({remote:'https://github.com/'+project+'.git',fetch:'',diff:args.includes('--name-only')?'app.mjs\\0lib/file.mjs\\0':'fixture diff',
        'merge-base':'',archive:'archive','rev-list':sha,'rev-parse':sha,
        'ls-remote':sha+'\\t'+args.at(-1),'for-each-ref':args.at(-1).split('-')[1]+' smoke passed, CI 1, SHA256 '+artifact})[args[0]]);
    };
    syncBuiltinESMExports();
    globalThis.fetch=async url=>{
      if(process.env.FAIL && url.includes('/healthz'))now+=12*3600000;
      if(url.includes('/healthz'))return Response.json({status:'ok',service:'laundrocat'},{headers:{
        'x-laundry-environment':'master','x-laundry-build':process.env.FAIL?'wrong':sha,
        'content-security-policy':"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        'x-content-type-options':'nosniff','referrer-policy':'strict-origin-when-cross-origin'}});
      assert(url.startsWith('https://api.github.com/repos/'+project+'/'));
      if(url.includes('/branches/')) return Response.json({name:'main',commit:{sha},protected:true});
      if(url.endsWith('/jobs')) return Response.json({jobs:[{name:'verify',head_sha:sha,conclusion:'success',steps:[{name:process.env.PRIVATE||'verify',conclusion:'success'}]}]});
      return Response.json({workflow_runs:[{id:1,head_repository:{full_name:project},head_sha:sha,head_branch:'main',conclusion:process.env.PRIVATE==='failed-ci'?'failure':'success',html_url:'fixture',run_attempt:1}]});
    };
  `;
  let version=1;
  const run=(stage,fail=false)=>spawnSync(process.execPath,['--import','data:text/javascript;base64,'+Buffer.from(mocks).toString('base64'),
    fileURLToPath(new URL('../scripts/review.mjs',import.meta.url)),stage,'1','b'.repeat(40),'a'.repeat(40)],
    {encoding:'utf8',env:typeof fail==='string'&&fail!=='conflict'?{PRIVATE:fail}:fail==='conflict'?{CONFLICT:'1'}:fail?{FAIL:'1'}:{},input:JSON.stringify({sourceVersion:version,story:'fixture',plan:'plan',tests:'tests'})});
  function pass(stage){
    const res=run(stage);
    assert.equal(res.status,0,res.stderr.slice(-900));
    assert.doesNotMatch(res.stderr,/Recording deferred/);
  }
  for(const stage of ['queue','prompt','status','design']) pass(stage);
  assert.match(run('sync').stderr,/Recording deferred/);
  writeFileSync(join(dir,'transport.json'),'[]',{mode:0o600});
  for(const stage of ['code','product','qa','master','gate','production']) pass(stage);
  version++;
  for(const stage of ['prompt','design','code','product','qa','master']) pass(stage);
  assert.notEqual(run('master','conflict').status,0);
  assert.equal(JSON.parse(run('status').stdout).decision,'rework');
  assert.notEqual(run('gate').status,0);
  version++;
  for(const stage of ['prompt','design','code','product','qa','master']) pass(stage);
  assert.notEqual(run('gate',true).status,0);
  assert.notEqual(run('gate').status,0);
  assert.equal(JSON.parse(run('status').stdout).decision,'rework');
  version++;
  pass('prompt');pass('design');
  const ci=run('code','failed-ci');
  assert.notEqual(ci.status,0);
  assert.match(ci.stderr,/Exact commit CI required/);
  assert.notEqual(run('gate').status,0);
  for(const name of ['private'+'@invalid.test','/'+'Users/example/check']){
    version++;
    pass('prompt');pass('design');
    const failed=run('code',name);
    assert.notEqual(failed.status,0);
    assert.match(failed.stderr,/Redaction required/);
    assert.doesNotMatch(failed.stderr,/Invoked with unredacted/);
    assert.equal(JSON.parse(run('status').stdout).decision,'rework');
  }
});
