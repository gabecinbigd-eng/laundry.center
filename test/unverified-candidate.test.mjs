// Run with node --test test/unverified-candidate.test.mjs in a Laundry.center checkout.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { actions, openWorkflow } from '../agent-workflow.mjs';

test('unverified evidence must never achieve release readiness', t => {
  let verifiedScreen=false;
  const db = openWorkflow(':memory:', ({action})=>verifiedScreen && action==='screen');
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
  step('po','suggest');
  step('po','discover');
  step('pdm','prioritize');
  assert.throws(()=>step('sec','screen'),/Verified security review required/);
  assert.throws(()=>step('ba','refine'),/denied/);
  verifiedScreen=true;
  step('sec','screen');
  step('ba','refine');
  step('ba','ready');
  step('dev','claim');
  assert.throws(()=>step('dev','submit'),/Verified candidate evidence required/);
  assert.equal(current.state,'In Development');
});
