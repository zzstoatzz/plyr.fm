import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthConfig } from '../src/auth-config.ts';
import { createJamCleanup, STARTING_MS, type HostedJam } from '../src/jam-cleanup.ts';

const did = 'did:plc:host', now = Date.UTC(2026, 11, 31, 5);
const config = createAuthConfig();
const cleanup = createJamCleanup(config), { sweep } = cleanup;

function tid(ms: number) {
  let value = BigInt(ms) * 1000n << 10n, text = '';
  for (let at = 0; at < 13; at++) { text = '234567abcdefghijklmnopqrstuvwxyz'[Number(value & 31n)] + text; value >>= 5n; }
  return text;
}
const old = tid(now - STARTING_MS - 1000), young = tid(now - 60_000);

function host(spaces: Record<string, string | undefined>, { pageSize = 100, refuse = false } = {}) {
  const deleted: string[] = [], left = new Map(Object.entries(spaces));
  const agent = { async handle(path: string, init?: RequestInit) {
    const url = new URL(path, 'https://pds.test');
    if (url.pathname.endsWith('listSpaces')) {
      assert.equal(url.searchParams.get('spaceDid'), did);
      assert.equal(url.searchParams.get('spaceType'), 'fm.plyr.next.jam');
      const all = [...left].sort(([a], [b]) => a < b ? -1 : 1).filter(([key]) => key > (url.searchParams.get('cursor') ?? ''));
      const page = all.slice(0, pageSize);
      return Response.json({ spaces: page.map(([key, spaceRev]) => ({ space: `at:space/${did}/fm.plyr.next.jam/${key}`, spaceRev })), cursor: page.at(-1)?.[0] });
    }
    assert.ok(url.pathname.endsWith('com.atproto.space.deleteSpace'));
    if (refuse) return Response.json({ error: 'InsufficientScope' }, { status: 403 });
    const key = (JSON.parse(String(init?.body)) as { space: string }).space.replace(`at:space/${did}/fm.plyr.next.jam/`, '');
    left.delete(key); deleted.push(key);
    return Response.json({});
  } };
  return { deleted, account: { did, agent, jamEnding: true } as const };
}
const says = (jam: HostedJam) => ({ now: () => now, hosted: async () => jam });

test('every jam but the one on now goes, across pages', async () => {
  const { account, deleted } = host({ a: old, b: old, c: old, d: old }, { pageSize: 2 });
  assert.equal(await sweep(account, says('c')), 3);
  assert.deepEqual(deleted, ['a', 'b', 'd']);
});

test('no jam on now: all of them go', async () => {
  const { account, deleted } = host({ a: old, b: old });
  await sweep(account, says(null));
  assert.deepEqual(deleted, ['a', 'b']);
});

test('a service that cannot say, or fails, deletes nothing', async () => {
  const { account, deleted } = host({ a: old, b: old });
  assert.equal(await sweep(account, { ...says(undefined), ended: 'a' }), 0);
  await assert.rejects(sweep(account, { ...says(null), hosted: async () => { throw new Error('offline'); } }));
  assert.deepEqual(deleted, []);
});

test('a space that may belong to a jam still starting stays, unless this app saw it end', async () => {
  const { account, deleted } = host({ starting: young, blank: undefined, over: young });
  await sweep(account, { ...says(null), ended: 'over' });
  assert.deepEqual(deleted, ['over']);
});

test('a jam this app thought was over stays when the service says it is on', async () => {
  const { account, deleted } = host({ a: young });
  await sweep(account, { ...says('a'), ended: 'a' });
  assert.deepEqual(deleted, []);
});

test('a session without the permission asks for nothing', async () => {
  const account = { did, jamEnding: false, agent: { handle: () => assert.fail('no request') } } as const;
  assert.equal(await sweep(account, { hosted: () => assert.fail('no question') }), 0);
});

test('it stops when the account changes', async () => {
  const { account, deleted } = host({ a: old, b: old });
  await sweep(account, { ...says(null), still: () => deleted.length === 0 });
  assert.deepEqual(deleted, ['a']);
});

test('only a clear answer from the service counts', async t => {
  const agent = { handle: async (path: string) => { assert.match(path, /lxm=fm\.plyr\.next\.jam\.join/); return Response.json({ token: 'signed' }); } };
  const answers: [() => Response, HostedJam][] = [
    [() => Response.json({ state: 'hosting', key: 'a' }), 'a'], [() => Response.json({ state: 'none' }), null], [() => Response.json({ state: 'unknown' }), undefined],
    [() => Response.json({ state: 'hosting' }), undefined], [() => Response.json({ state: 'new' }), undefined], [() => Response.json({}), undefined],
    [() => Response.json({ state: 'none' }, { status: 503 }), undefined], [() => new Response('not found', { status: 404 }), undefined], [() => { throw new Error('offline'); }, undefined]
  ];
  for (const [answer, means] of answers) {
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.ok(String(url).endsWith('/v1/jams/hosting'));
      assert.deepEqual(JSON.parse(String(init.body)), { serviceToken: 'signed' });
      return answer();
    });
    assert.equal(await cleanup.hostedJam({ agent }), means);
  }
});

test('it runs at sign-in, and when a jam hosted here is over, but not for someone else’s jam', async t => {
  const { account, deleted } = host({ mine: young, before: old });
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ state: 'none' }));
  const handle = account.agent.handle;
  account.agent.handle = async (path, init) => path.includes('getServiceAuth') ? Response.json({ token: 'signed' }) : handle(path, init);
  const settle = () => new Promise(done => setTimeout(done, 20));
  const watching = cleanup.watch(() => account, undefined, 0);
  watching.account(); watching.account();
  await settle();
  assert.deepEqual(deleted, ['before']);
  watching.jam({ host: 'did:plc:else', key: 'theirs' }); watching.jam({ host: did, key: 'mine' }); watching.jam({ host: did, key: 'mine' });
  await settle();
  assert.deepEqual(deleted, ['before']);
  watching.jam(undefined);
  await settle();
  assert.deepEqual(deleted, ['before', 'mine']);
});

test('only a grant to delete the account’s own jam spaces counts', () => {
  const scope = config.GRANULAR_SCOPE_PARTS.join(' ');
  assert.ok(config.hasJamEndGrant(scope, did));
  assert.ok(!config.hasJamEndGrant(config.JAM_SCOPE_PARTS.join(' '), did));
  assert.ok(!config.hasJamEndGrant('space:fm.plyr.next.jam?authority=did:plc:else&manage=delete', did));
});
