import { test } from 'node:test';
import assert from 'node:assert/strict';
import { equipment } from '../views.mjs';

test('parts display their own assembly evidence and prevent unknown quantities from entering rebuild kits', () => {
  const model = {
    id: 1, slug: 'test-model', brand: 'Test Brand', model_number: 'T1', attributes: {},
    documents: [], image: { url: 'https://example.test/model', title: 'Manufacturer photo' },
    parts: [{
      id: 9, part_number: 'A909', name: 'Basket seal', part_system: 'Spin',
      part_type: 'Seal', description: 'Seal for the wash basket.', quantity: null,
      kit_eligible: 0, serial_from: null, url: 'https://example.test/manual#page=3',
      diagram_url: 'https://example.test/manual#page=2',
    }],
  };
  const html = equipment(model, { csrf: 'test', role: 'owner' }, []);
  assert.match(html, /Manufacturer photo/);
  assert.match(html, /Spin/);
  assert.match(html, /A909/);
  assert.match(html, /Quantity undocumented/);
  assert.match(html, /https:\/\/example\.test\/manual#page=2/);
  assert.doesNotMatch(html, /name="parts"/);
  assert.doesNotMatch(html, /action="\/workspace\/kits"/);
});
