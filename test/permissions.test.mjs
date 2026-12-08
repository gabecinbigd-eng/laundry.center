import test from 'node:test';
import assert from 'node:assert/strict';
import { canManageUsers, canManageLocations, canOperate, canViewParts } from '../permissions.mjs';

test('workspace roles grant only their intended access, with platform admin overriding membership', () => {
  const matrix = {
    guest: [false,false,false,false],
    owner: [true,true,true,true],
    manager: [false,true,true,true],
    staff: [false,false,true,true],
    accountant: [false,false,false,true],
  };
  const permissions = [canManageUsers,canManageLocations,canOperate,canViewParts];
  for (const [role,expected] of Object.entries(matrix)) {
    assert.deepEqual(permissions.map(check=>check({role,paid_workspace:1})),expected,role);
  }
  assert.deepEqual(permissions.map(check=>check({role:'manager',paid_workspace:0})),[false,false,false,false]);
  assert.deepEqual(permissions.map(check=>check({role:null,is_admin:1,paid_workspace:0})),[true,true,true,true]);
});
