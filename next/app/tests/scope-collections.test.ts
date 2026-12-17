import assert from 'node:assert/strict';
import test from 'node:test';
import { PERMISSION_SETS, SCOPE_PARTS, hasJamGrant } from '../src/auth-config.ts';

// sign-in asks for the full set; a host expands it into these parts
const expanded = [...SCOPE_PARTS.filter(part => !part.startsWith('include:')), ...PERMISSION_SETS[0].parts];

// A space scope without a collection makes the PDS expand it from the space
// type's published lexicon; zds rejects the token exchange when that lookup fails.
test('every requested space scope names its collections', () => {
  for (const part of expanded.filter(value => value.startsWith('space:'))) {
    assert.ok(new URLSearchParams(part.split('?')[1]).getAll('collection').length > 0, part);
  }
});

test('the requested scope still carries the jam grant', () => {
  assert.equal(hasJamGrant(expanded.join(' ')), true);
});
