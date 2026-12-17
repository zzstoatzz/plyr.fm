import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UPLOAD_PART_BYTES } from '@plyr/next-core/publishing/upload-model';
import { main, fixtureIdentity } from './verify-upload.mjs';

test('resume binds both existing fixture identifiers and requires full-size mode', () => {
  const env = { VERIFY_UPLOAD_FULLSIZE: 'true', RESUME_UPLOAD_ID: 'de9b411a-4b7d-4cbd-90e8-e985445ebd54', RESUME_RECORD_RKEY: '3n24pxgwdfk2w' };
  assert.deepEqual(fixtureIdentity(env), { uploadId: env.RESUME_UPLOAD_ID, rkey: env.RESUME_RECORD_RKEY, resume: true });
  for (const patch of [{ VERIFY_UPLOAD_FULLSIZE: 'false' }, { RESUME_UPLOAD_ID: '' }, { RESUME_RECORD_RKEY: '' }, { RESUME_UPLOAD_ID: '../other' }, { RESUME_RECORD_RKEY: '../other' }]) assert.throws(() => fixtureIdentity({ ...env, ...patch }));
  assert.equal(fixtureIdentity({}).resume, false);
});

for (const state of ['complete', 'transferring']) test(`resume refuses ${state === 'complete' ? 'completed bytes' : 'an existing record'} before mutations`, async t => {
  const env = { LIVE_CHECK_PDS: 'https://fixture.invalid', LIVE_CHECK_HANDLE: 'fixture.invalid', LIVE_CHECK_PASSWORD: 'secret', CLOUDFLARE_API_TOKEN: 'secret', CLOUDFLARE_ACCOUNT_ID: 'fixture', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTIONS: 'true', RUNNER_OS: 'Linux', VERIFY_UPLOAD_FULLSIZE: 'true', RESUME_UPLOAD_ID: 'de9b411a-4b7d-4cbd-90e8-e985445ebd54', RESUME_RECORD_RKEY: '3n24pxgwdfk2w' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const cwd = process.cwd(), directory = await mkdtemp(join(tmpdir(), 'upload-resume-'));
  Object.assign(process.env, env); process.chdir(directory);
  t.after(async () => { process.chdir(cwd); await rm(directory, { recursive: true }); for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const owner = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', hash = createHash('sha256').update(owner).digest('hex');
  const audioUrl = `https://plyr-next-audio.n8-3e9.workers.dev/media/${hash}/${env.RESUME_UPLOAD_ID}`;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    if (path.endsWith('createSession')) return Response.json({ did: owner, accessJwt: 'session' });
    if (path.endsWith('getServiceAuth')) return Response.json({ token: 'scoped-token' });
    if (path.endsWith('/v1/terms')) return Response.json({ current: '2026-12-17', accepted: '2026-12-17' });
    if (path.endsWith('/authorize')) return Response.json({ capability: 'capability', expiresAt: Date.now() + 299000, uploadUrl: audioUrl.replace('/media/', '/v1/uploads/') });
    assert.ok(!init.method || init.method === 'GET', 'resume preflight must not mutate');
    if (path.endsWith('getRecord')) return Response.json({ value: { title: 'existing record' } });
    return Response.json({ state, partSizeBytes: 10485760, partCount: 154, reservedBytes: 1610612736, recoveryRequired: false, receivedParts: [], reservedDigests: [], ...(state === 'complete' ? { audioUrl } : {}) });
  });
  await assert.rejects(main({ deleteObject: async () => { assert.fail('must not remove existing bytes'); } }), state === 'complete' ? /unfinished fixture/ : /absent canonical record/);
});

for (const failure of [undefined, 'start-invalid', 'start-lost', 'part', 'status', 'create', 'activate', 'cleanup']) test(`deployed fixture exact cleanup: ${failure ?? 'success'}`, async t => {
  const env = { LIVE_CHECK_PDS: 'https://fixture.invalid', LIVE_CHECK_HANDLE: 'fixture.invalid', LIVE_CHECK_PASSWORD: 'secret', CLOUDFLARE_API_TOKEN: 'secret', CLOUDFLARE_ACCOUNT_ID: 'fixture', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const owner = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  let admission, bytes, audioUrl, published = false, deleted, removed, cancelled = false;
  const status = state => {
    const parts = bytes ? [{ number: 1, sha256: createHash('sha256').update(bytes).digest('hex') }] : [];
    return { state, partSizeBytes: 10485760, partCount: 1, reservedBytes: ['published', 'cancelled'].includes(state) ? 0 : admission.sizeBytes, recoveryRequired: false, receivedParts: parts, reservedDigests: parts, ...(['complete', 'published'].includes(state) ? { audioUrl } : {}) };
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname;
    const response = (value, status = 200) => Response.json(value, { status });
    const body = () => JSON.parse(init.body);
    if (path.endsWith('createSession')) return response({ did: owner, accessJwt: 'session' });
    if (path.endsWith('getServiceAuth')) return response({ token: 'scoped-token' });
    if (path.endsWith('/v1/terms')) return response({ current: '2026-12-17', accepted: '2026-12-17' });
    if (path.endsWith('/authorize')) {
      admission = body();
      const hash = createHash('sha256').update(owner).digest('hex');
      audioUrl = `https://plyr-next-audio.n8-3e9.workers.dev/media/${hash}/${admission.uploadId}`;
      return response({ capability: 'capability', expiresAt: Date.now() + 299000, uploadUrl: audioUrl.replace('/media/', '/v1/uploads/') });
    }
    if (path.endsWith('deleteRecord')) { deleted = body(); return response({}); }
    if (path.endsWith('createRecord')) {
      assert.equal(`at://${body().repo}/${body().collection}/${body().rkey}`, admission.recordUri);
      assert.deepEqual(body().record.tags, ['integration-test']);
      if (failure === 'create') throw new TypeError('lost create response');
      return response({});
    }
    if (path.includes('/media/')) {
      if (!published) return new Response(null, { status: 404 });
      const disposition = new URL(url).searchParams.get('download') === '1' ? { 'content-disposition': 'attachment; filename="audio.wav"' } : {};
      if (init.method === 'HEAD') return new Response(null, { headers: { ...disposition, 'content-length': String(bytes.length), 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-disposition' } });
      if (init.headers?.range) return new Response(bytes.subarray(0, 44), { status: 206, headers: { ...disposition, 'content-range': `bytes 0-43/${bytes.length}` } });
      return new Response(bytes, { headers: { 'x-content-type-options': 'nosniff' } });
    }
    if (path.endsWith('/parts/1')) { bytes = init.body; return response(failure === 'part' ? { error: 'do not expose private payloads' } : { number: 1, sha256: createHash('sha256').update(bytes).digest('hex') }, failure === 'part' ? 503 : 200); }
    if (path.endsWith('/finish')) return response(status('complete'));
    if (path.endsWith('/activate')) {
      published = failure !== 'activate';
      return response(published ? status('published') : { error: 'record authority unavailable' }, published ? 200 : 503);
    }
    if (init.method === 'DELETE') { cancelled = true; return response(status('cancelled')); }
    if (!init.method || init.method === 'GET') {
      return response({ ...status('transferring'), ...(failure === 'status' ? { state: 'unsupported' } : {}) });
    }
    if (failure === 'start-lost') throw new TypeError('lost successful start');
    return response(failure === 'start-invalid' ? {} : status('transferring'));
  });
  let deletes = 0;
  const run = main({ deleteObject: async key => { removed = key; if (++deletes === 2 && failure === 'cleanup') throw new Error('denied'); } });
  if (failure) await assert.rejects(run, error => {
    assert.ok(!error.message.includes('do not expose private payloads'));
    if (failure === 'activate') assert.equal(error.code, 'record authority unavailable');
    return true;
  }); else await run;
  assert.equal(`at://${deleted.repo}/${deleted.collection}/${deleted.rkey}`, admission.recordUri);
  assert.equal(removed, `plyr-next-audio/uploads/${createHash('sha256').update(owner).digest('hex')}/${admission.uploadId}`);
  assert.equal(cancelled, ['start-invalid', 'start-lost', 'part', 'status'].includes(failure));
});

test('diagnostics retain a bounded public proof without record or upload writes', async t => {
  const env = { LIVE_CHECK_PDS: 'https://fixture.invalid', LIVE_CHECK_HANDLE: 'fixture.invalid', LIVE_CHECK_PASSWORD: 'secret', CLOUDFLARE_API_TOKEN: 'secret', CLOUDFLARE_ACCOUNT_ID: 'fixture', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch', DIAGNOSE_UPLOAD: 'true' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const cwd = process.cwd(), directory = await mkdtemp(join(tmpdir(), 'upload-proof-'));
  process.chdir(directory);
  t.after(async () => {
    process.chdir(cwd); await rm(directory, { recursive: true });
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  const owner = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).includes('createSession')) return Response.json({ did: owner, accessJwt: 'session' });
    assert.ok(!init.method || init.method === 'GET', 'diagnostic must not write');
    if (String(url).includes('plc.directory')) return Response.json({ id: owner, verificationMethod: [], service: [{ id: '#atproto_pds', serviceEndpoint: 'https://fixture.invalid' }] });
    if (String(url).includes('describeRepo')) return Response.json({ collections: ['fm.plyr.track'] });
    if (String(url).includes('listRecords')) { assert.equal(new URL(url).searchParams.get('limit'), '1'); return Response.json({ records: [{ uri: `at://${owner}/fm.plyr.track/key`, cid: 'cid' }] }); }
    assert.ok(String(url).includes('sync.getRecord'));
    return new Response('proof');
  });
  await main({ deleteObject: () => { throw new Error('diagnostics must not delete objects'); } });
  assert.equal(await readFile(join(directory, 'upload-diagnostic/record.car'), 'utf8'), 'proof');
});

test('fixture refuses nonmanual or nonmain use before network mutations', async t => {
  const env = { LIVE_CHECK_PDS: 'https://fixture.invalid', LIVE_CHECK_HANDLE: 'fixture.invalid', LIVE_CHECK_PASSWORD: 'secret', CLOUDFLARE_API_TOKEN: 'secret', CLOUDFLARE_ACCOUNT_ID: 'fixture', GITHUB_REF: 'refs/heads/not-main', GITHUB_EVENT_NAME: 'workflow_dispatch' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  let called = false;
  t.mock.method(globalThis, 'fetch', async () => { called = true; throw new Error('unexpected request'); });
  await assert.rejects(main(), /manual main-only fixture/);
  assert.equal(called, false);
});

test('only an executor deploy push may run the fixture outside a manual dispatch', async t => {
  const base = { LIVE_CHECK_PDS: 'https://fixture.invalid', LIVE_CHECK_HANDLE: 'fixture.invalid', LIVE_CHECK_PASSWORD: 'secret', CLOUDFLARE_API_TOKEN: 'secret', CLOUDFLARE_ACCOUNT_ID: 'fixture', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push', GITHUB_ACTIONS: 'true', RUNNER_OS: 'Linux' };
  const keys = [...Object.keys(base), 'GITHUB_WORKFLOW', 'VERIFY_UPLOAD_PROCESSING', 'VERIFY_UPLOAD_FULLSIZE'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('stop at the network'); });
  for (const extra of [
    { GITHUB_WORKFLOW: 'next audio service', VERIFY_UPLOAD_PROCESSING: 'true' },
    { GITHUB_WORKFLOW: 'deploy next processing' },
    { GITHUB_WORKFLOW: 'deploy next processing', VERIFY_UPLOAD_PROCESSING: 'true', VERIFY_UPLOAD_FULLSIZE: 'true' },
  ]) {
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, base, extra);
    await assert.rejects(main(), /manual main-only fixture/);
  }
  assert.equal(calls, 0);
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, base, { GITHUB_WORKFLOW: 'deploy next processing', VERIFY_UPLOAD_PROCESSING: 'true' });
  await assert.rejects(main(), /stop at the network/);
  assert.equal(calls, 1);
});

test('full-size fixture refuses local execution before network or allocation', async t => {
  const env = { LIVE_CHECK_PDS: 'https://fixture.invalid', LIVE_CHECK_HANDLE: 'fixture.invalid', LIVE_CHECK_PASSWORD: 'secret', CLOUDFLARE_API_TOKEN: 'secret', CLOUDFLARE_ACCOUNT_ID: 'fixture', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch', VERIFY_UPLOAD_FULLSIZE: 'true', GITHUB_ACTIONS: 'false', RUNNER_OS: 'Linux' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  let called = false;
  t.mock.method(globalThis, 'fetch', async () => { called = true; throw new Error('unexpected request'); });
  await assert.rejects(main(), /cloud-only/);
  assert.equal(called, false);
});

for (const lostReceipt of [false, true]) test(`prepublication cancels the transfer with ${lostReceipt ? 'a lost' : 'an acknowledged'} part receipt`, async t => {
  const env = { LIVE_CHECK_PDS: 'https://fixture.invalid', LIVE_CHECK_HANDLE: 'fixture.invalid', LIVE_CHECK_PASSWORD: 'secret',
    GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'workflow_dispatch', VERIFY_UPLOAD_PREPUBLICATION: 'true' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const owner = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  let recordReads = 0, mediaReads = 0, admission, uploadUrl, cancelled = false, receipt;
  const status = () => Response.json({ state: cancelled ? 'cancelled' : 'transferring', partSizeBytes: UPLOAD_PART_BYTES, partCount: Math.ceil(admission.sizeBytes / UPLOAD_PART_BYTES),
    reservedBytes: cancelled ? 0 : admission.sizeBytes, recoveryRequired: false, receivedParts: receipt ? [receipt] : [], reservedDigests: receipt ? [receipt] : [] });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const address = new URL(url);
    if (address.pathname.endsWith('createSession')) return Response.json({ did: owner, accessJwt: 'session' });
    if (address.pathname.endsWith('getServiceAuth')) return Response.json({ token: 'scoped-token' });
    if (address.pathname.endsWith('/v1/terms')) return Response.json({ current: '2026-12-17', accepted: '2026-12-17' });
    if (address.pathname.endsWith('getRecord')) {
      assert.equal(init.method, 'GET');
      assert.equal(address.searchParams.get('repo'), owner);
      if (++recordReads > 1) assert.equal(`at://${owner}/${address.searchParams.get('collection')}/${address.searchParams.get('rkey')}`, admission.recordUri);
      return Response.json({ error: 'RecordNotFound' }, { status: 400 });
    }
    if (address.pathname.endsWith('/authorize')) {
      admission = JSON.parse(init.body);
      uploadUrl = `https://plyr-next-audio.n8-3e9.workers.dev/v1/uploads/${createHash('sha256').update(owner).digest('hex')}/${admission.uploadId}`;
      return Response.json({ capability: 'capability', expiresAt: Date.now() + 299000, uploadUrl });
    }
    if (url === uploadUrl + '/parts/1') {
      assert.equal(init.method, 'PUT');
      assert.equal(init.body.length, UPLOAD_PART_BYTES);
      assert.ok(init.body.length < admission.sizeBytes, 'the final part must remain unsent');
      receipt = { number: 1, sha256: createHash('sha256').update(init.body).digest('hex') };
      if (lostReceipt) throw new TypeError('lost part response');
      return Response.json(receipt);
    }
    if (url === uploadUrl) {
      if (init.method === 'DELETE') cancelled = true;
      else assert.ok(['POST', 'GET'].includes(init.method));
      return status();
    }
    assert.equal(url, uploadUrl.replace('/v1/uploads/', '/media/'));
    assert.ok(['GET', 'HEAD'].includes(init.method));
    mediaReads++;
    return new Response(null, { status: 404 });
  });
  const run = main({ deleteObject: () => assert.fail('multipart cancellation owns cleanup') });
  if (lostReceipt) await assert.rejects(run, /lost part response/);
  else await run;
  assert.equal(cancelled, true);
  assert.equal(recordReads, 2);
  assert.equal(mediaReads, lostReceipt ? 2 : 4);
});
