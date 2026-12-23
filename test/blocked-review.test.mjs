// Run with node --test test/blocked-review.test.mjs in a Laundry.center checkout.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { actions, openWorkflow, WorkflowError } from '../agent-workflow.mjs';

test('a changed candidate reported while blocked cannot retain release approval', t => {
  const db = openWorkflow(':memory:', ({sha,action})=>action==='screen'||sha==='a'.repeat(40));
  t.after(() => db.close());
  db.apply({role:'owner', principal:'owner'}, {
    action:'configure', request:randomUUID(), paused:'0', launch:'', version:0
  });
  let current;
  function step(role, action, extra={}) {
    const input = Object.fromEntries(actions[action][3].split(' ').map(k=>[k,'synthetic']));
    current = db.apply({role, principal:role}, {
      ticket:current?.id, version:current?.version, request:randomUUID(), action,
      ...input, priority:'1', checksPassed:'yes', sha:'a'.repeat(40), ...extra
    });
  }
  for (const pair of ['po suggest','po discover','pdm prioritize','sec screen','ba refine','ba ready',
    'dev claim','dev submit','pdm accept','qa test','qa pass','pm block']) {
    step(...pair.split(' '));
  }
  assert.equal(current.state,'Blocked');
  assert.equal(current.previous,'Ready for Release');
  let outcome='recorded';
  try {
    step('dev','changed',{reason:'Synthetic PR head advanced to '+ 'b'.repeat(40)});
  } catch (error) {
    if (!(error instanceof WorkflowError)) throw error;
    outcome=error.message;
  }
  const duringBlock=current.state;
  if (duringBlock==='Blocked') step('pm','resume',{resolution:'Dependency restored'});
  const {state,product,qa,sha}=db.list()[0];
  t.diagnostic(JSON.stringify({outcome,duringBlock,state,product,qa,sha}));
  assert.deepEqual({outcome,duringBlock,state,product,qa,sha}, {
    outcome:'recorded',duringBlock:'Blocked',state:'Returned for Fix',
    product:undefined,qa:undefined,sha:undefined
  });
});
