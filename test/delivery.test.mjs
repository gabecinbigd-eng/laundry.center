import test from 'node:test';
import assert from 'node:assert/strict';
import {windowAt,choose} from '../delivery-window.mjs';
import {previewMode,previewGuard} from '../preview.mjs';
import {layout} from '../views.mjs';

test('Chicago windows, weekends, DST and work carried across days',()=>{
  const at=s=>windowAt(new Date(s));
  assert.equal(at('2026-12-23T11:59Z'),null);
  const am=at('2026-12-23T12:00Z'),pm=at('2026-12-23T19:00Z');
  assert.equal(am.slot,'morning');
  assert.equal(pm.slot,'afternoon');
  assert.equal(at('2026-12-24T00:00Z'),null);
  assert.equal(at('2026-12-26T12:00Z'),null);
  assert.equal(at('2026-07-01T11:00Z').slot,'morning');
  assert.equal(at('2026-07-01T23:00Z'),null);
  const prior={...am,ticket:1};
  const rows=[{id:1,state:'In Development'},{id:2,state:'Suggested Improvement',priority:1}];
  assert.equal(choose(rows,prior,pm).id,1);
  assert.equal(choose(rows,prior,at('2026-12-24T12:00Z')).id,1);
  rows[0].state='Ready for Acceptance';
  assert.equal(choose(rows,prior,am),null);
  assert.equal(choose(rows,prior,pm).id,2);
  rows[0].state='Closed';
  assert.equal(choose(rows,prior,am),null);
  assert.equal(choose(rows,prior,pm).id,2);
});
test('previews isolate databases and prevent submissions, session reuse and private pages',()=>{
  assert.equal(previewMode({}), '');
  assert.doesNotMatch(layout({body:'',brand:'Laundry'}),/class="environment/);
  for(const name of ['dev','staging','master']){
    const env={LC_PREVIEW:name,PUBLIC_URL:'https://'+name+'.laundry.center',DB_USER:'x_lc'+name,DB_NAME:'x_lc'+name};
    assert.equal(previewMode(env),name);
    assert.throws(()=>previewMode({...env,DB_NAME:'live'}));
    assert.match(layout({body:'',brand:'Laundry',preview:name}),new RegExp('environment-'+name+'">'+name.toUpperCase()));
    const guard=previewGuard(name);
    const res={set(){},sendStatus:n=>n,status:n=>({type:()=>({send:()=>n})})};
    const req={headers:{cookie:'sample'},hostname:name+'.laundry.center',path:'/catalog',method:'GET'};
    assert.equal(guard(req,res,()=>true),true);
    assert.equal(req.headers.cookie,undefined);
    assert.equal(guard({...req,path:'/admin/agents'},res),404);
    assert.equal(guard({...req,method:'POST'},res),405);
    assert.equal(guard({...req,hostname:'laundry.center'},res),421);
  }
});
