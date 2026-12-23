// Run with node --test test/unverified-candidate.test.mjs in a Laundry.center checkout.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { actions, openWorkflow, WorkflowError } from '../agent-workflow.mjs';

test('unverified evidence must never achieve release readiness', t => {
  const db = openWorkflow(':memory:');
  t.after(() => db.close());
  db.apply({role:'owner', principal:'owner'}, {
    action:'configure', request:randomUUID(), paused:'0', launch:'', version:0
  });
  let current;
  function step(role, action, extra={}) {
    const input = Object.fromEntries(actions[action][3].split(' ').map(k=>[k,'synthetic']));
    current = db.apply({role, principal:role}, {
      ticket:current?.id, version:current?.version, request:randomUUID(), action,
      ...input, priority:'1', checksPassed:'yes', sha:'b'.repeat(40), ...extra
    });
  }
  for (const pair of ['po suggest','po discover','pdm prioritize','ba refine','ba ready',
    'dev claim','dev submit','pdm accept','qa test','qa pass']) {
    try {step(...pair.split(' '));}
    catch (error) {
      if (!(error instanceof WorkflowError) || !['dev submit','pdm accept','qa test','qa pass'].includes(pair)) throw error;
      break;
    }
  }
  t.diagnostic(JSON.stringify({state:current.state,sha:current.sha,pr:current.pr}));
  assert.notEqual(current.state,'Ready for Release');
});
