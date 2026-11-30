import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorText, pick, bi } from '../src/i18n.mjs';

test('erorile de pe server se traduc doar când aplicația e în engleză', () => {
  assert.equal(errorText('stația nu răspunde', 'ro'), 'stația nu răspunde');
  assert.equal(errorText('stația nu răspunde', 'en'), 'the station is not responding');
  assert.equal(errorText('curentul trebuie să fie între 6 și 32 A', 'en'), 'the current must be between 6 and 32 A');
  assert.equal(errorText('consumul invalid', 'en'), 'invalid consumption');
  assert.equal(errorText('ceva nou', 'en'), 'ceva nou');
});

test('textele în două limbi: alege limba, cu româna de rezervă', () => {
  assert.equal(pick(bi('da', 'yes'), 'en'), 'yes');
  assert.equal(pick(bi('da', 'yes'), 'ro'), 'da');
  assert.equal(pick('simplu', 'en'), 'simplu');
});
