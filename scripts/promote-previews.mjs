// Run from a trusted, reviewed checkout. Never run a candidate's scripts with SSH credentials.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {windowAt} from '../delivery-window.mjs';

const repo='gabecinbigd-eng/laundry.center';
const git=(...args)=>execFileSync('git',args,{maxBuffer:32*1024*1024});
const rev=process.argv[2];
assert.match(rev||'',/^[a-f0-9]{40}$/);
assert.equal(git('remote','get-url','origin').toString().trim(),'https://github.com/'+repo+'.git');
git('fetch','origin','--tags');
assert.equal(git('rev-parse','HEAD').toString().trim(),rev,'Require exact trusted checkout');
assert.equal(git('status','--porcelain','--untracked-files=no').length,0);
const credentials=execFileSync('git',['credential','fill'],{
  input:'protocol=https\nhost=github.com\npath='+repo+'.git\n\n',encoding:'utf8',
  env:{...process.env,GIT_TERMINAL_PROMPT:'0'}
});
const token=credentials.match(/^password=(.+)$/m)?.[1];
assert.ok(token,'Authenticated GitHub checkout required');
async function github(path) {
  const response=await fetch('https://api.github.com/repos/'+repo+path,{
    headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(15000)
  });
  if(!response.ok) throw Error('GitHub lookup failed '+response.status);
  return response.json();
}
const {workflow_runs:runs}=await github('/actions/workflows/verify.yml/runs?event=push&head_sha='+rev);
const run=runs.find(r=>r.head_sha===rev && r.head_repository?.full_name===repo);
assert.ok(run && run.conclusion==='success','A successful exact-commit workflow is required');
const {jobs}=await github('/actions/runs/'+run.id+'/jobs');
assert.ok(jobs.some(j=>j.name==='verify' && j.conclusion==='success' && j.head_sha===rev));
const {sshArgs}=await import(process.env.LC_SSH_MODULE||'../../my-jobs/scripts/remote.mjs');
const installer=readFileSync(new URL('./install-preview.sh',import.meta.url),'utf8');
const archive=git('archive','--format=tar',rev,'--',':(top,glob)*.mjs','public','data','package.json','package-lock.json','schema.sql','agent-team.json');
const digest=createHash('sha256').update(archive).digest('hex');
const quoted="'"+installer.replaceAll("'","'\\''")+"'";
for (const target of ['dev','staging','master']) {
  const window=windowAt(new Date());
  assert.ok(window && window.minutesLeft>=5,'Outside promotion window');
  const branch=await github('/branches/'+encodeURIComponent(run.head_branch));
  assert.equal(branch.commit.sha,rev,'Stale candidate');
  const result=execFileSync('ssh',[...sshArgs,'bash -c '+quoted+' -- '+target+' '+rev+' '+digest],
    {input:archive,encoding:'utf8',timeout:180000});
  assert.ok(result.includes(target+' '+rev+' '+digest+' OK'));
  console.log(result.trim());
  const tag='preview-'+target+'-'+rev;
  if(!git('tag','--list',tag).length) git('tag','-a',tag,rev,'-m',target+' smoke passed, CI '+run.id+', SHA256 '+digest);
  assert.equal(git('rev-list','-1',tag).toString().trim(),rev);
  git('push','origin','refs/tags/'+tag);
}
console.log('Three previews verified. Production requires independent release evidence.');
