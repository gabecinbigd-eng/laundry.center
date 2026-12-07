import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canSuggestSerial, serialRangeMatch } from '../serial-lookup.mjs';

const match = serial => serialRangeMatch(serial,'SNR123000000','SNR123700000');

test('serial autocomplete requires five decimal digits', () => {
  assert.equal(canSuggestSerial('SNR1234'), false);
  assert.equal(canSuggestSerial('SNR12345'), true);
  assert.equal(canSuggestSerial('12345'), true);
  assert.equal(canSuggestSerial('SNR12345<'), false);
});

test('serial autocomplete handles partial prefixes and inclusive full bounds', () => {
  assert.deepEqual(match('12345'), { hit: true, complete: false, serial: 'SNR12345' });
  assert.deepEqual(match('snr123700000'), { hit: true, complete: true, serial: 'SNR123700000' });
  assert.equal(match('SNR123700001').hit, false);
  assert.equal(match('SNR12299').hit, false);
  assert.equal(match('XYZ12345').hit, false);
});
