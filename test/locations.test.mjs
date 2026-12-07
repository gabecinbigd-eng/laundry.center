import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readLocation } from '../locations.mjs';
import { workspace, equipment } from '../views.mjs';

const contact = {
  name: ' Downtown Laundry ', business_type: 'hybrid',
  address_line_1: '1 Example Street', city: 'Dallas', country: 'United States',
};

test('location intake trims contact fields and stores only known offerings once', () => {
  const { record, errors } = readLocation({
    ...contact, services: ['pickup','delivery','pickup','unknown'], amenities: 'bar',
    other_offerings: '  Custom event  ',
  });
  assert.deepEqual(errors, []);
  assert.equal(record.name, 'Downtown Laundry');
  assert.deepEqual(record.services, ['pickup','delivery']);
  assert.deepEqual(record.amenities, ['bar']);
  assert.equal(record.other_offerings, 'Custom event');
});

test('location intake rejects missing address, unknown types and oversized contact values', () => {
  const { errors } = readLocation({ ...contact, address_line_1: '', business_type: 'unknown', office_phone: '1'.repeat(41) });
  assert.deepEqual(errors, ['Street address','Office phone','Laundromat type']);
});

test('workspace puts location setup ahead of fleet and model registration requires a location', () => {
  const user = { name: 'Example', role: 'owner', csrf: 'example' };
  const html = workspace(user, [], [], [], []);
  assert.ok(html.indexOf('Set up your first location') < html.indexOf('Equipment fleet'));
  const model = { id: 1, slug: 'test-model', attributes: {}, parts: [], documents: [] };
  assert.doesNotMatch(equipment(model, user, []), /action="\/workspace\/assets"/);
  const location = { id: 3, name: '<Example>', city: 'Dallas' };
  assert.match(equipment(model, user, [location]), /<option value="3">&lt;Example&gt; · Dallas/);
});
