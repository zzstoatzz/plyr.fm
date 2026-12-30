import assert from 'node:assert/strict';
import test from 'node:test';
import { addedBy, jamPeople, jamWith } from '../src/jam-words.ts';

const name = (did: string) => ({ 'did:plc:me': 'june', 'did:plc:a': 'mara', 'did:plc:b': 'theo' })[did];

test('a jam is named after someone else in it, and how many more', () => {
  assert.equal(jamWith(['did:plc:me'], 1, 'did:plc:me', name), 'jam');
  assert.equal(jamWith(['did:plc:me', 'did:plc:a'], 2, 'did:plc:me', name), 'jam with mara');
  assert.equal(jamWith(['did:plc:me', 'did:plc:a', 'did:plc:b'], 3, 'did:plc:me', name), 'jam with mara +1');
  assert.equal(jamWith(['did:plc:me', 'did:plc:new'], 2, 'did:plc:me', name), 'jam with someone');
});

test('everyone is named in a small jam, and the first two in a big one', () => {
  assert.equal(jamPeople(['you'], 1), 'nobody else is here yet');
  assert.equal(jamPeople(['you', 'mara'], 2), 'you and mara');
  assert.equal(jamPeople(['you', 'mara', 'theo'], 3), 'you, mara and theo');
  assert.equal(jamPeople(['you', 'mara', 'theo', 'bo'], 4), 'you, mara and 2 more');
});

test('a song’s key says who added it; a song without one says nothing', () => {
  assert.equal(addedBy('did:plc:a/3lk'), 'did:plc:a');
  assert.equal(addedBy('did:web:mara.test/unrecorded'), 'did:web:mara.test');
  for (const key of [undefined, '', '3lk', 'did:plc:a']) assert.equal(addedBy(key), undefined);
});
