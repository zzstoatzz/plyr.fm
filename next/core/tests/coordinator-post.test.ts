import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { postCoordinator } from '../src/coordinator-post.ts';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function answers(...statuses: number[]) {
  const calls: RequestInit[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push(init ?? {});
    return new Response('{}', { status: statuses[Math.min(calls.length - 1, statuses.length - 1)] });
  }) as typeof fetch;
  return calls;
}
const now = { wait: async () => {} };

test('a busy coordinator is asked again until it admits', async () => {
  const calls = answers(503, 503, 200);
  const response = await postCoordinator('https://jams.example/v1/playback/join', { body: '{}' }, now);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.method === 'POST' && call.body === '{}'));
});

test('a coordinator that stays busy answers 503 after three tries', async () => {
  const calls = answers(503);
  assert.equal((await postCoordinator('https://jams.example/v1/preferences', {}, now)).status, 503);
  assert.equal(calls.length, 3);
});

test('other answers come back on the first try', async () => {
  for (const status of [200, 403, 409, 500]) {
    const calls = answers(status);
    assert.equal((await postCoordinator('https://jams.example/v1/jams/join', {}, now)).status, status);
    assert.equal(calls.length, 1);
  }
});

test('an aborted request is not retried', async () => {
  const controller = new AbortController();
  controller.abort();
  const calls = answers(503);
  assert.equal((await postCoordinator('https://jams.example/v1/jams/join', { signal: controller.signal }, now)).status, 503);
  assert.equal(calls.length, 1);
});
