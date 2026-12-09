import test from 'node:test';
import assert from 'node:assert/strict';
import { canManageBilling,canOperate,canViewParts } from '../permissions.mjs';
import { setAccountStatus, subscriptionInfo, userMaySignIn } from '../user-subscriptions.mjs';

test('subscription labels describe the workspace and never treat a guest as a subscriber',()=>{
  assert.deepEqual(subscriptionInfo({plan_status:'unsubscribed'}),{plan:'None',status:'No subscription',seats:null});
  assert.equal(subscriptionInfo({plan_status:'legacy'}).status,'Legacy');
  assert.deepEqual(subscriptionInfo({plan_status:'past_due',stripe_subscription:'sub_x',staff_seats:'4'}),
    {plan:'LaundroCat Workspace',status:'Past due',seats:4});
});

test('demo keeps sign-in without paid access and active accounts still require a paid workspace',()=>{
  const demo={role:'owner',account_status:'demo',paid_workspace:1,location_ids:null,email_verified_at:'yes'};
  assert.equal(userMaySignIn(demo),true);
  assert.equal(canViewParts(demo),false);
  assert.equal(canOperate(demo),false);
  assert.equal(canManageBilling(demo),false);
  assert.equal(userMaySignIn({...demo,account_status:'inactive'}),false);
  assert.equal(canViewParts({...demo,account_status:'active',paid_workspace:0}),false);
  assert.equal(canViewParts({...demo,account_status:'active'}),true);
});

test('deactivation audits the change, revokes sessions and leaves workspace billing untouched',async()=>{
  const actions=[];
  const admin={id:7,is_admin:1};
  const run=work=>work({async execute(sql,args){
    actions.push({sql,args});
    if (sql.startsWith('SELECT id FROM users')) return [[{id:7}]];
    if (sql.startsWith('SELECT account_status')) return [[{account_status:'active',is_admin:0}]];
    return [{}];
  }});
  assert.equal(await setAccountStatus({id:3},2,'inactive',run),false);
  assert.equal(await setAccountStatus(admin,7,'inactive',run),false);
  assert.equal(await setAccountStatus(admin,2,'inactive',run),true);
  assert.deepEqual(actions.find(row=>row.sql.includes('INSERT INTO user_account_status_events')).args,[2,7,'active','inactive']);
  assert.ok(actions.some(row=>row.sql.startsWith('DELETE FROM sessions')));
  assert.ok(actions.some(row=>row.sql.startsWith('DELETE FROM catalog_mcp_tokens')));
  assert.ok(!actions.some(row=>/UPDATE organizations/.test(row.sql)));
});
