import assert from 'node:assert/strict';
import test from 'node:test';
import { createAuthState, type Did } from '../src/auth-state.ts';
import type { AuthConfig } from '../src/auth-config.ts';

const never = () => false;
const config = {
  BASE_SCOPE_PARTS: [], SCOPE_PARTS: [], SYNC_SCOPE_PARTS: [], AUDIENCE_ALIASES: new Map(),
  hasJamGrant: never, hasJamWriteGrant: never, hasJamEndGrant: never, hasSyncGrant: never, hasPrivatePublishGrant: never, hasPrivateDeleteGrant: never, hasPrivateEditGrant: never, hasUploadGrant: never,
  hasDownloadGrant: never, hasPolicyGrant: never, hasCommentGrant: never, hasPreferencesGrant: never, hasCloseGrant: never, hasReportGrant: never, hasModeratorGrant: never, hasNotificationGrant: never, hasGroupProofGrant: never, hasPlaylistGrant: never
} as unknown as AuthConfig;
const agent = () => ({ handle: async () => new Response('{}') });

test('a subscriber that throws on an account switch leaves the switch whole', async () => {
  const auth = createAuthState(config, a => a);
  const seen: (string | null)[] = [];
  const thrown: unknown[] = [];
  const original = globalThis.reportError;
  globalThis.reportError = (error: unknown) => { thrown.push(error); };
  try {
    auth.subscribe(() => { if (auth.getAuth().did === 'did:plc:b') throw new TypeError('like button read a track that was gone'); });
    auth.subscribe(() => { seen.push(auth.getAuth().did); });
    auth.setAuth('did:plc:a' as Did, agent(), 'atproto');
    assert.doesNotThrow(() => auth.setAuth('did:plc:b' as Did, agent(), 'atproto'));
    auth.setAuth('did:plc:a' as Did, agent(), 'atproto');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(seen, ['did:plc:a', 'did:plc:b', 'did:plc:a']);
    assert.equal(auth.getAuth().did, 'did:plc:a');
    assert.equal(thrown.length, 1, 'the error still surfaces, after every subscriber ran');
  } finally { globalThis.reportError = original; }
});

test('a read the host leaves hanging is asked again, and fails like a dropped connection after three tries', async context => {
  const { readsAnswerInTime } = await import('../src/auth-state.ts');
  const { noAnswer, plainMessage } = await import('../src/plain-error.ts');
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0, hang = 1;
  const host = { handle: (_path: string, init?: RequestInit) => {
    calls++;
    if (calls > hang) return Promise.resolve(new Response('{"ok":true}'));
    return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('Aborted'))));
  } };
  const reads = readsAnswerInTime(host, 1000);
  const first = reads.handle('/xrpc/com.atproto.repo.getRecord');
  await new Promise(resolve => setImmediate(resolve));
  context.mock.timers.tick(1000);
  assert.equal((await first).ok, true);
  assert.equal(calls, 2);
  calls = 0; hang = 9;
  const stuck = reads.handle('/xrpc/com.atproto.repo.getRecord').catch(failure => failure);
  for (let tick = 0; tick < 3; tick++) { await new Promise(resolve => setImmediate(resolve)); context.mock.timers.tick(1000); }
  const failure = await stuck;
  assert.equal(calls, 3);
  assert.ok(noAnswer(failure));
  assert.equal(plainMessage(failure), "your PDS isn't answering. try again in a moment.");
  // writes go once, however long they take
  calls = 0;
  const write = reads.handle('/xrpc/com.atproto.repo.createRecord', { method: 'POST', body: '{}' });
  context.mock.timers.tick(5000);
  write.catch(() => undefined);
  assert.equal(calls, 1);
});

test('the caller\'s own abort still stops a reply after its headers arrive, and is never asked again', async () => {
  const { readsAnswerInTime } = await import('../src/auth-state.ts');
  let calls = 0, seen: AbortSignal | undefined;
  const reads = readsAnswerInTime({ handle: async (_path: string, init?: RequestInit) => { calls++; seen = init?.signal ?? undefined; return new Response('{}'); } }, 1000);
  const caller = new AbortController();
  await reads.handle('/xrpc/com.atproto.repo.getRecord', { signal: caller.signal });
  caller.abort();
  assert.equal(seen?.aborted, true);
  const early = new AbortController(); early.abort();
  calls = 0;
  await assert.rejects(readsAnswerInTime({ handle: (_p: string, init?: RequestInit) => { calls++; return init?.signal?.aborted ? Promise.reject(new Error('Aborted')) : Promise.resolve(new Response('{}')); } }, 1000)
    .handle('/xrpc/com.atproto.repo.getRecord', { signal: early.signal }));
  assert.equal(calls, 1);
});

test('an update pinned to its revision is re-sent when the host hangs; a create never is', async context => {
  const { readsAnswerInTime } = await import('../src/auth-state.ts');
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const host = { handle: (_path: string, init?: RequestInit) => {
    calls++;
    if (calls > 1) return Promise.resolve(new Response('{}'));
    return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('Aborted'))));
  } };
  const reads = readsAnswerInTime(host, 1000);
  const put = reads.handle('/xrpc/com.atproto.repo.putRecord', { method: 'post', body: JSON.stringify({ rkey: 'a', record: {}, swapRecord: 'bafyold' }) });
  await new Promise(resolve => setImmediate(resolve));
  context.mock.timers.tick(1000);
  assert.equal((await put).ok, true);
  assert.equal(calls, 2);
  calls = 0;
  const create = reads.handle('/xrpc/com.atproto.repo.createRecord', { method: 'post', body: JSON.stringify({ record: {}, swapRecord: 'x' }) });
  context.mock.timers.tick(5000);
  create.catch(() => undefined);
  assert.equal(calls, 1);
});
