import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acquisitionDay, businessDayAfter, classifyReply } from './provider-acquisition.mjs';
import { acquisitionMcp } from './provider-acquisition-admin.mjs';

test('campaign milestones use the Chicago calendar and skip weekends',()=>{
  assert.equal(acquisitionDay(new Date('2026-12-10T02:00:00Z')),'2026-12-09');
  assert.deepEqual([3,7,14].map(days=>businessDayAfter('2026-12-09',days)),['2026-12-14','2026-12-18','2026-12-29']);
});
test('campaign replies identify candidate terms and requests without granting approvals',()=>{
  const reply = classifyReply('Our processing rate is 2.2%.\nPlease provide your EIN.\nSandbox details are attached.',
    [{name:'Wholesale price list.pdf'}]);
  assert.deepEqual(reply.requirements,['business_identity']);
  assert.deepEqual(reply.findings.map(row=>row.kind),['processing_quote','hardware_price','sandbox']);
});
test('all campaign MCP tools are reserved for active admin credentials',()=>{
  assert.equal(acquisitionMcp.length,14);
  for (const tool of acquisitionMcp) {
    assert.equal(tool.visible('write'),true);
    for (const scope of ['read',{workspace:{org:1}},{customer:{order:'a'}}]) assert.equal(tool.visible(scope),false);
  }
});
