// Trusted workstation broker. Supply a reviewed test summary and AC mapping over stdin.
import {execFileSync} from 'node:child_process';
import {randomUUID,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {windowAt} from '../delivery-window.mjs';

const [ticket,version,number]=process.argv.slice(2).map(Number);
assert.ok([ticket,version,number].every(n=>Number.isSafeInteger(n)&&n>0));
assert.ok(windowAt(new Date()));
const {tests,mapping}=JSON.parse(readFileSync(0,'utf8'));
for(const value of [tests,mapping]) assert.ok(typeof value==='string'&&value.trim()&&value.length<=3000);
const repo='gabecinbigd-eng/laundry.center';
const key=readFileSync(join(homedir(),'.local/share/laundry-center/implementation.pem'));
const credentials=execFileSync('git',['credential','fill'],{
  input:'protocol=https\nhost=github.com\npath='+repo+'.git\n\n',encoding:'utf8',
  env:{...process.env,GIT_TERMINAL_PROMPT:'0'}
});
const token=credentials.match(/^password=(.+)$/m)?.[1];
assert.ok(token);
async function get(path) {
  const response=await fetch('https://api.github.com/repos/'+repo+path,{
    headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(15000)
  });
  assert.equal(response.status,200);
  return response.json();
}
const pr=await get('/pulls/'+number);
assert.equal(pr.base.ref,'main');
assert.equal(pr.head.repo.full_name,repo);
assert.equal(pr.state,'open');
assert.ok(!pr.draft && pr.head.ref.startsWith('feature/LC-'+ticket+'-'));
assert.equal(pr.mergeable,true,'GitHub must finish conflict checks');
const sha=pr.head.sha;
const {workflow_runs:runs}=await get('/actions/workflows/verify.yml/runs?event=push&head_sha='+sha);
const run=runs.find(r=>r.head_sha===sha && r.head_branch===pr.head.ref && r.head_repository.full_name===repo);
assert.equal(run?.conclusion,'success');
const {jobs}=await get('/actions/runs/'+run.id+'/jobs');
assert.ok(jobs.some(j=>j.head_sha===sha && j.name==='verify' && j.conclusion==='success'));
const workflow=await get('/contents/.github/workflows/verify.yml?ref='+sha);
assert.ok(readFileSync(new URL('../.github/workflows/verify.yml',import.meta.url)).equals(Buffer.from(workflow.content,'base64')));
assert.equal((await get('/pulls/'+number)).head.sha,sha);
const payload=JSON.stringify({action:'submit',request:randomUUID(),ticket,version,pr:pr.html_url,sha,checksPassed:'yes',
  tests:run.html_url+' '+tests,mapping,expires:Date.now()+90000});
const signature=sign(null,Buffer.from(payload),key).toString('base64');
const {sshArgs}=await import(process.env.LC_SSH_MODULE||'../../my-jobs/scripts/remote.mjs');
process.stdout.write(execFileSync('ssh',[...sshArgs,'cd ~/private/laundry-center-agents/runner && /opt/alt/alt-nodejs24/root/usr/bin/node scripts/weekday-worker.mjs submit'],
  {input:JSON.stringify({payload,signature}),encoding:'utf8',timeout:30000}));
