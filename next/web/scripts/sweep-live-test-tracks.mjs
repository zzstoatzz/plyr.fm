// Deletes every track left on the dedicated live-check account, public or only you, whatever state
// an earlier run (or a hand-run test) left it in. CI runs it after the live checks on every deploy,
// even when they fail. (The api already keeps these accounts out of discovery.) A track titled
// "live … check <ISO time>" goes at once; any other track on the account goes once it is an hour old,
// so a check still running is never pulled out from under itself.
import assert from 'node:assert/strict';
import net from 'node:net';

// runners have no IPv6 route, and node gives each address 250ms before giving up on all of them,
// so a slow TCP handshake to the PDS failed the whole deploy check (12-14). give each address 5s.
net.setDefaultAutoSelectFamilyAttemptTimeout(5_000);

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
assert.ok(handle && password && origin, 'missing dedicated account credentials');
const api = 'https://api.next.plyr.fm';
const collection = 'fm.plyr.track';
const privateSpace = did => `at:space/${did}/fm.plyr.privateMedia/self`;
const testTitle = /^live .+ check \d{4}-\d{2}-\d{2}T/;
const staleAfterMs = 60 * 60 * 1000;
// the age rule only ever applies to an account minted for the checks, never one with real tracks on it
const dedicatedHandle = /^live-[a-z-]+\.pds\.plyr\.fm$/;
let dedicated = false;
const isLeftover = (value, now = Date.now()) => testTitle.test(value?.title ?? '')
  || (dedicated && now - Date.parse(value?.createdAt ?? '') > staleAfterMs);
// fixtures earlier staging smoke runs left in the legacy staging collection, never cleaned up by those runs
const stagingCollection = 'fm.plyr.stg.track';
const stagingFixture = /^(publishing smoke \d+ |stg smoke )/;

const request = (url, init) => fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) });
const xrpc = method => new URL('/xrpc/' + method, origin);
async function call(method, { params, body, token } = {}) {
  const url = xrpc(method);
  if (params) url.search = new URLSearchParams(params).toString();
  const response = await request(url, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token } }
    : { headers: token ? { authorization: 'Bearer ' + token } : {} });
  const value = await response.json().catch(() => ({}));
  return { ok: response.ok, value };
}
async function all(method, params, token) {
  const records = [];
  let cursor;
  do {
    const { ok, value } = await call(method, { params: { ...params, limit: '100', ...(cursor ? { cursor } : {}) }, token });
    if (!ok) {
      if (['SpaceNotFound', 'RepoNotFound'].includes(value.error)) return records;
      throw new Error(`${method} failed: ${value.error ?? 'unavailable'}`);
    }
    records.push(...(value.records ?? []));
    cursor = value.cursor;
  } while (cursor);
  return records;
}

// the api waits at most 10s per call, so ask again until the index has dropped it or a minute is up
async function awaitRemoval(uri) {
  let status = 'no answer';
  for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
    const response = await request(`${api}/xrpc/fm.plyr.unspecced.awaitRecord?${new URLSearchParams({ uri, timeoutMs: '10000' })}`).catch(error => error);
    const value = response instanceof Response ? await response.json().catch(() => ({})) : {};
    status = value.status ?? value.error ?? (response instanceof Response ? `http ${response.status}` : response.name);
    if (status !== 'pending' && response instanceof Response && response.ok) return status;
    if (response instanceof Response && response.status < 500 && !response.ok) return status;
  }
  return status;
}

const { ok, value: session } = await call('com.atproto.server.createSession', { body: { identifier: handle, password } });
assert.ok(ok && session.did?.startsWith('did:plc:') && session.accessJwt, 'could not sign in to the test account');
const token = session.accessJwt, did = session.did;
dedicated = dedicatedHandle.test(session.handle ?? '');
const errors = [];
let removed = 0;

try {
  for (const record of await all('com.atproto.repo.listRecords', { repo: did, collection }, token)) {
    if (!isLeftover(record.value)) continue;
    const rkey = record.uri.split('/').pop();
    const result = await call('com.atproto.repo.deleteRecord', { body: { repo: did, collection, rkey, swapRecord: record.cid }, token });
    if (!result.ok) { errors.push(new Error(`could not delete public "${record.value.title}": ${result.value.error}`)); continue; }
    // the index drops it from the firehose; wait so a stale row never outlives the record
    const status = await awaitRemoval(record.uri);
    if (!['deleted', 'absent'].includes(status)) errors.push(new Error(`"${record.value.title}" is still indexed (${status})`));
    removed++;
    console.log(`deleted public "${record.value.title}"`);
  }
  for (const record of await all('com.atproto.repo.listRecords', { repo: did, collection: stagingCollection }, token)) {
    if (!stagingFixture.test(record.value?.title ?? '')) continue;
    const rkey = record.uri.split('/').pop();
    const result = await call('com.atproto.repo.deleteRecord', { body: { repo: did, collection: stagingCollection, rkey, swapRecord: record.cid }, token });
    if (!result.ok) { errors.push(new Error(`could not delete staging fixture "${record.value.title}": ${result.value.error}`)); continue; }
    removed++;
    console.log(`deleted staging fixture "${record.value.title}"`);
  }
  for (const record of await all('com.atproto.space.listRecords', { space: privateSpace(did), repo: did, collection }, token)) {
    if (!isLeftover(record.value)) continue;
    const result = await call('com.atproto.space.deleteRecord', { body: { space: privateSpace(did), repo: did, collection, rkey: record.rkey }, token });
    if (!result.ok) { errors.push(new Error(`could not delete only-you "${record.value.title}": ${result.value.error}`)); continue; }
    removed++;
    console.log(`deleted only-you "${record.value.title}"`);
  }
} finally {
  await call('com.atproto.server.deleteSession', { body: {}, token: session.refreshJwt }).catch(() => {});
}
console.log(`removed ${removed} live test track${removed === 1 ? '' : 's'}`);
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
