import assert from 'node:assert/strict';
import test from 'node:test';
import { createKnownAccounts } from '../src/account/known-accounts.ts';

const LEGACY = 'https://next.plyr.fm/oauth-native-client-metadata.json';
const PLYR = 'https://plyr.fm/oauth-native-client-metadata.json';
function memory(seed: Record<string, string> = {}) {
  const values = new Map(Object.entries(seed));
  return { values, read: (key: string) => values.get(key) ?? null, write: (key: string, value: string) => { values.set(key, value); }, remove: (key: string) => { values.delete(key); } };
}

test('an account signed in before several accounts keeps its client when another account signs in', () => {
  const local = memory({ 'plyr-next:client-id': PLYR });
  const accounts = createKnownAccounts(local, LEGACY);
  accounts.adoptSignedIn('did:plc:alice');
  accounts.madeBy('did:plc:bob', PLYR);
  assert.equal(accounts.clientFor('did:plc:alice'), PLYR);

  const old = memory();
  const before = createKnownAccounts(old, LEGACY);
  before.adoptSignedIn('did:plc:alice');
  before.madeBy('did:plc:bob', PLYR);
  assert.equal(before.clientFor('did:plc:alice'), LEGACY, 'no key at all meant next.plyr.fm made it');
  before.pinSignedIn('did:plc:alice');
  assert.equal(old.values.get('plyr-next:client-id'), LEGACY, 'older builds restore the signed-in account with its own client');
});

test('the list keeps the most recent account first and marks ones without a session as signed out', () => {
  const accounts = createKnownAccounts(memory(), LEGACY);
  accounts.remember('did:plc:alice', 'alice.test');
  accounts.remember('did:plc:bob', null);
  accounts.remember('did:plc:alice', null);
  assert.deepEqual(accounts.list(), [{ did: 'did:plc:alice', handle: 'alice.test' }, { did: 'did:plc:bob', handle: null }]);
  assert.deepEqual(accounts.others('did:plc:alice', new Set(['did:plc:alice'])), [{ did: 'did:plc:bob', handle: null, signedIn: false }]);
  accounts.forget('did:plc:bob');
  assert.deepEqual(accounts.others('did:plc:alice', new Set()), []);
});

test('a damaged list reads as empty', () => {
  assert.deepEqual(createKnownAccounts(memory({ 'plyr-next:accounts': '{nope' }), LEGACY).list(), []);
  assert.deepEqual(createKnownAccounts(memory({ 'plyr-next:accounts': '[{"handle":"x"},{"did":"did:plc:a"}]' }), LEGACY).list(), [{ did: 'did:plc:a', handle: null }]);
});
