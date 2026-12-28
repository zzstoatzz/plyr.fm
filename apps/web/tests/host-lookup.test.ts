import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { sayFailure } from '@plyr/next-core/plain-error';
import { LookupStalled, lookupFetch, lookupStalled } from '../src/lib/account/host-lookup.ts';

const handle = 'https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=nate.example';
const plc = 'https://plc.directory/did%3Aplc%3Aabc';
const resource = 'https://pds.example/.well-known/oauth-protected-resource';
const par = 'https://pds.example/oauth/par';

type Answer = 'hangs' | 'fails' | 'half' | { status?: number; body?: unknown };
/** a network that answers each request to a host with the next thing in its list (the last one repeats) */
function network(answers: Record<string, Answer[]>) {
  const asked: string[] = [], signals: AbortSignal[] = [];
  const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const list = answers[url.host] ?? ['fails'];
    const answer = list[Math.min(asked.filter(host => host === url.host).length, list.length - 1)]!;
    asked.push(url.host);
    if (init?.signal) signals.push(init.signal);
    const aborted = new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
    aborted.catch(() => {});
    if (answer === 'hangs') return aborted;
    if (answer === 'fails') throw new TypeError('Failed to fetch');
    // headers, then a body that never ends
    if (answer === 'half') return new Response(new ReadableStream({ start(stream) { init?.signal?.addEventListener('abort', () => stream.error(init.signal!.reason)); } }));
    return Response.json(answer.body ?? {}, { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { asked, signals, fetch: lookupFetch(base) };
}

const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
/** what a request came to, with the clock moved on `ms` in one-second steps */
async function after(ms: number, request: Promise<Response>) {
  let outcome: Response | Error | undefined;
  request.then(response => { outcome = response; }, error => { outcome = error; });
  await flush();
  for (let gone = 0; gone < ms && !outcome; gone += 1000) { mock.timers.tick(1000); await flush(); }
  return outcome;
}

test.beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
test.afterEach(() => mock.timers.reset());

test('a handle Bluesky never answers for is found by pds.plyr.fm', async () => {
  const { asked, signals, fetch } = network({ 'public.api.bsky.app': ['hangs'], 'pds.plyr.fm': [{ body: { did: 'did:plc:abc' } }] });
  const answer = await after(4000, fetch(handle));
  assert.deepEqual(await (answer as Response).json(), { did: 'did:plc:abc' });
  assert.deepEqual(asked, ['public.api.bsky.app', 'pds.plyr.fm']);
  assert.equal(signals[0]!.aborted, true, 'the request nobody is waiting for is dropped');
});

test('Bluesky answering in time is the only one asked', async () => {
  const { asked, fetch } = network({ 'public.api.bsky.app': [{ body: { did: 'did:plc:abc' } }] });
  assert.equal((await after(0, fetch(handle)) as Response).status, 200);
  mock.timers.tick(60_000);
  await flush();
  assert.deepEqual(asked, ['public.api.bsky.app']);
});

test('a handle nobody knows says so, without waiting out a silent second server', async () => {
  const no = { status: 400, body: { error: 'InvalidRequest', message: 'Unable to resolve handle' } };
  const { fetch } = network({ 'public.api.bsky.app': [no], 'pds.plyr.fm': ['hangs'] });
  const answer = await after(4000, fetch(handle)) as Response;
  assert.equal(answer.status, 400);
  assert.deepEqual(await answer.json(), no.body);
});

for (const [name, url, host, words] of [
  ['who a handle is', handle, 'public.api.bsky.app', "couldn't look up that account right now. try again in a minute."],
  ['the DID document', plc, 'plc.directory', "couldn't look up that account right now. try again in a minute."],
  ["the host's metadata", resource, 'pds.example', "pds.example isn't answering. try again in a minute."],
] as const) {
  for (const silence of ['hangs', 'half'] as const) test(`${name}: ${silence} for good, and it gives up in words after 15 s`, async () => {
    const { asked, fetch } = network({ [host]: [silence], 'pds.plyr.fm': [silence] });
    const answer = await after(15_000, fetch(url));
    assert.ok(answer instanceof LookupStalled);
    assert.equal(answer.host, host);
    // the OAuth library hands it on inside errors of its own
    assert.equal(sayFailure(lookupStalled(new Error('Failed to resolve identity', { cause: new Error('x', { cause: answer }) })), 'fallback'), words);
    assert.equal(asked.length, 2, 'asked twice, then left alone');
  });
}

test('a lookup that hung once is asked again and works', async () => {
  const { fetch } = network({ 'plc.directory': ['hangs', { body: { id: 'did:plc:abc' } }] });
  assert.equal((await after(4000, fetch(plc)) as Response).status, 200);
});

test("a host without that metadata is believed the first time, and a broken one isn't", async () => {
  const missing = network({ 'pds.example': [{ status: 404 }] });
  assert.equal((await after(0, missing.fetch(new Request(resource))) as Response).status, 404);
  assert.equal(missing.asked.length, 1);
  const broken = network({ 'pds.example': [{ status: 502 }, {}] });
  assert.equal((await after(0, broken.fetch(new Request(resource))) as Response).status, 200);
});

test('no connection fails at once, as itself', async () => {
  const { fetch } = network({});
  assert.ok(await after(0, fetch(plc)) instanceof TypeError);
});

test('the sign-in request goes out once and is given 30 s', async () => {
  const { asked, fetch } = network({ 'pds.example': ['hangs'] });
  const request = fetch(new Request(par, { method: 'POST', body: 'client_id=x' }));
  assert.equal(await after(29_000, request), undefined);
  assert.ok(await after(1000, request) instanceof LookupStalled);
  assert.equal(asked.length, 1);
});

test('everything else, a token refresh above all, is left alone', async () => {
  const { signals, fetch } = network({ 'pds.example': ['hangs'] });
  assert.equal(await after(120_000, fetch('https://pds.example/oauth/token', { method: 'POST', body: 'grant_type=refresh_token' })), undefined);
  assert.equal(signals.length, 0);
});

test("the caller's own cancel still cancels", async () => {
  const { signals, fetch } = network({ 'plc.directory': ['hangs'] });
  const caller = new AbortController();
  const request = fetch(plc, { signal: caller.signal });
  caller.abort(new Error('changed my mind'));
  assert.equal((await after(0, request) as Error).message, 'changed my mind');
  assert.equal(signals[0]!.aborted, true);
});
