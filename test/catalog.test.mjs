import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appliesToSerial } from '../catalog.mjs';
import { passwordHash, safeEqual } from '../auth.mjs';
import { collectEvidence } from '../ai.mjs';
import { escape, nextPage, home, plans } from '../views.mjs';
import { handleMcp } from '../mcp.mjs';

test('serial bounds require evidence and include their endpoints', () => {
  const range = { serial_from: '0002', serial_to: '0010' };
  for (const serial of ['0002', '0005', '0010']) assert.equal(appliesToSerial(range, serial), true);
  for (const serial of ['', '2', '0001', '0011', '002A']) assert.equal(appliesToSerial(range, serial), false);
  assert.equal(appliesToSerial({ serial_from: 'AX1', serial_to: 'AX1' }, 'AX1'), true);
  assert.equal(appliesToSerial({ serial_from: 'AX1', serial_to: 'AX3' }, 'AX2'), false);
  assert.equal(appliesToSerial({ serial_from: null, serial_to: null }, ''), true);
});

test('account hashes include a salt and comparisons reject missing values', () => {
  const hash = passwordHash('test-password');
  assert.notEqual(hash, passwordHash('test-password'));
  assert.equal(safeEqual(hash, passwordHash('test-password', hash.split(':')[0])), true);
  assert.equal(safeEqual(hash, undefined), false);
});

test('catalog evidence keeps documents distinct from their unindexed contents', () => {
  const result = collectEvidence([{ title: 'Spec', url: 'https://example.test/spec', model_number: 'T-1',
    attributes: { Capacity: '40 lb' }, parts: [],
    documents: [{ title: 'Manual', url: 'https://example.test/manual', kind: 'Owner manual' }] }]);
  assert.match(result[0].text, /40 lb/);
  assert.match(result[1].text, /No document text available/);
});

test('views escape catalog fields and allowlist sign-in return paths', () => {
  assert.equal(escape('<script>'), '&lt;script&gt;');
  assert.equal(nextPage('//example.test'), '/workspace');
  assert.equal(nextPage('/ask?model=dexter-t-600'), '/ask?model=dexter-t-600');
  const html = home([], [{ id: 1, name: 'Dexter <Pro>' }]);
  assert.match(html, /\/images\/owner-running-store\.jpg/);
  assert.match(html, /\/images\/helping-customers\.jpg/);
  assert.match(html, /\/images\/guiding-employees\.jpg/);
  assert.match(html, /\/images\/morning-freedom\.jpg/);
  assert.match(html, /\/images\/family-time\.jpg/);
  assert.match(html, /Dexter &lt;Pro&gt;/);
  assert.match(html, /action="\/plans"/);
  assert.match(plans('Missing email'), /Missing email/);
});

test('MCP validates origins and authenticates before returning tool schemas', async () => {
  process.env.MCP_TOKEN = 'test-credential-with-sufficient-length';
  const req = { method: 'POST', headers: { origin: 'https://attacker.test' }, get: () => undefined,
    body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } };
  const res = { sendStatus: status => status, json: data => data, set: () => res };
  assert.equal(await handleMcp(req, res, 'https://catalog.test'), 403);
  delete req.headers.origin;
  assert.equal(await handleMcp(req, res, 'https://catalog.test'), 401);
  req.headers.authorization = 'Bearer ' + process.env.MCP_TOKEN;
  const response = await handleMcp(req, res, 'https://catalog.test');
  assert.deepEqual(response.result.tools.map(tool => tool.name), [
    'search_catalog','get_model','catalog_usage','catalog_brands','catalog_series','catalog_models','catalog_model_parts',
  ]);
  req.body.method = 'tools/call';
  req.body.params = {name:'add_edit_brand',arguments:{record:{name:'Denied'}}};
  assert.match((await handleMcp(req,res,'https://catalog.test')).error.message,/editor credential/);
  req.body.params = {name:'add_kit_vendor',arguments:{name:'Denied',capabilities:['sells_kits']}};
  assert.match((await handleMcp(req,res,'https://catalog.test')).error.message,/editor credential/);
  req.body.params = {name:'catalog_models',arguments:{brand_id:'1'}};
  assert.match((await handleMcp(req,res,'https://catalog.test')).error.message,/Invalid tool arguments/);
});
