import assert from 'node:assert/strict';
import test from 'node:test';
import { clearAcceptedCreates } from '../src/publishing/create-record.ts';
import { PlainError } from '../src/plain-error.ts';
import type { CreateOperation } from '../src/publishing/create-operation.ts';

const owner = 'did:plc:fixture';
const list = (rkey: string, cid?: string): CreateOperation => ({
  owner, collection: 'fm.plyr.list', rkey, uri: `at://${owner}/fm.plyr.list/${rkey}`, record: { name: 'old' }, ...(cid ? { cid } : {})
});
const creator = {
  check: async (operation: CreateOperation) => operation.cid
    ? { state: 'accepted' as const, uri: operation.uri, cid: operation.cid }
    : operation.rkey === 'broken' ? Promise.reject(new Error('offline')) : { state: 'missing' as const, uri: operation.uri }
};

test('an album the PDS already took is cleared and holds nothing up', async () => {
  const deleted: string[] = [];
  const waiting = await clearAcceptedCreates([list('3n4a', 'bafyold')], creator, { delete: async operation => { deleted.push(operation.rkey); } });
  assert.equal(waiting, false);
  assert.deepEqual(deleted, ['3n4a']);
});

test('an unconfirmed or unreachable create still waits and stays for recovery', async () => {
  const deleted: string[] = [];
  const waiting = await clearAcceptedCreates([list('3n4a', 'bafy'), list('3n4b'), list('broken')], creator, { delete: async operation => { deleted.push(operation.rkey); } });
  assert.equal(waiting, true);
  assert.deepEqual(deleted, ['3n4a']);
});

test('an account switch during the check says so instead of reading as unconfirmed', async () => {
  const switched = { check: async () => { throw new PlainError('account changed before publishing.'); } };
  await assert.rejects(clearAcceptedCreates([list('3n4a')], switched, { delete: async () => {} }), /account changed/);
});
