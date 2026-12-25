import assert from 'node:assert/strict';
import test from 'node:test';
import { createBlockList } from '../src/block-list.ts';

// a preferences record held in memory, answering getRecord/putRecord like an account host
function host(initial?: string[]) {
  let record: Record<string, unknown> | null = initial ? { blockedAccounts: initial } : null;
  let cid = 0;
  const rpc = {
    async get() {
      return record ? { ok: true, status: 200, data: { uri: 'at://did:plc:me/x.preferences/self', cid: `c${cid}`, value: record } }
        : { ok: false, status: 400, data: { error: 'RecordNotFound' } };
    },
    async post(_method: string, options: { input: { record: Record<string, unknown> } }) { record = options.input.record; cid++; return { ok: true, status: 200, data: { uri: 'u', cid: `c${cid}` } }; },
  };
  return { rpc: rpc as never, saved: () => record?.blockedAccounts };
}

function setup(account: { did: string | null; feedPreferences: boolean }, saved?: string[]) {
  const store = new Map<string, string>();
  const account$ = { ...account };
  const listeners = new Set<() => void>();
  const remote = host(saved);
  let authorized = 0;
  const list = createBlockList({
    getAuth: () => ({ did: account$.did as never, rpc: account$.did ? remote.rpc : null, feedPreferences: account$.feedPreferences }),
    subscribeAuth: listener => listeners.add(listener),
    collection: 'x.preferences' as never,
    storage: { read: key => store.get(key) ?? null, write: (key, value) => { store.set(key, value); } },
    authorize: async () => { authorized++; account$.feedPreferences = true; },
  });
  return { list, remote, store, authorized: () => authorized };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('the saved list is read once the account allows it, and kept on the device', async () => {
  const { list, store } = setup({ did: 'did:plc:me', feedPreferences: true }, ['did:plc:troll']);
  await settle();
  assert.ok(list.blocked().has('did:plc:troll'));
  assert.equal(store.get('plyr-next:blocked:did:plc:me'), '["did:plc:troll"]');
});

test('a block shows at once, asks for the grant when missing, and merges with what is saved', async () => {
  const { list, remote, authorized } = setup({ did: 'did:plc:me', feedPreferences: false }, ['did:plc:other']);
  let heard = 0;
  list.subscribe(() => { heard++; });
  const saving = list.set('did:plc:troll', true);
  assert.ok(list.blocked().has('did:plc:troll'), 'shown before the save finishes');
  await saving;
  assert.equal(authorized(), 1);
  assert.deepEqual(remote.saved(), ['did:plc:other', 'did:plc:troll']);
  assert.ok(heard >= 2);
  await list.set('did:plc:troll', false);
  assert.equal(list.unblocks(), 1);
  assert.ok(!list.blocked().has('did:plc:troll'));
});

test('a list read before a block, or another block on its way, never brings a blocked account back', async () => {
  const { list, remote } = setup({ did: 'did:plc:me', feedPreferences: true }, ['did:plc:old']);
  const seen: string[][] = [];
  list.subscribe(() => { seen.push([...list.blocked()]); });
  const first = list.set('did:plc:a', true); // the list's first read is still on its way
  const second = list.set('did:plc:b', true);
  await Promise.all([first, second]);
  await settle();
  assert.ok(seen.slice(1).every(blocked => blocked.includes('did:plc:a') && blocked.includes('did:plc:b')), JSON.stringify(seen));
  assert.deepEqual(remote.saved(), ['did:plc:old', 'did:plc:a', 'did:plc:b'], 'both are saved');
  assert.deepEqual([...list.blocked()], ['did:plc:old', 'did:plc:a', 'did:plc:b']);
});

test('signed out or blocking yourself is refused, and a failed save goes back', async () => {
  const signedOut = setup({ did: null, feedPreferences: false });
  await assert.rejects(signedOut.list.set('did:plc:troll', true), /sign in to block/);
  const me = setup({ did: 'did:plc:me', feedPreferences: true });
  await assert.rejects(me.list.set('did:plc:me', true), /block yourself/);
  me.remote.rpc.post = async () => { throw new Error('offline'); };
  await assert.rejects(me.list.set('did:plc:troll', true), /offline/);
  assert.ok(!me.list.blocked().has('did:plc:troll'));
});

test('listeners hear about a list that changed, not one that was read again and is the same', async () => {
  const { list } = setup({ did: 'did:plc:me', feedPreferences: true });
  let heard = 0;
  list.subscribe(() => { heard++; });
  await settle();
  assert.equal(heard, 0);
  await list.set('did:plc:troll', true);
  assert.equal(heard, 1);
});
