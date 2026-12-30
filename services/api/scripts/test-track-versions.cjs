// The versions of a track over HTTP, on a database made by the real migrations: the record changes,
// and only its artist hears about the audio it had before.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHmac, randomBytes } = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { identity, serviceToken } = require('../../../apps/ios/scripts/queue-fixture.cjs');

const admin = 'postgresql://zig_test:zig_test@127.0.0.1:5435/zig_test', name = 'track_versions_http';
const database = admin.replace(/zig_test$/, name);
const psql = (url, ...statements) => execFileSync('psql', [url, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', ...statements.flatMap(text => ['-c', text])], { encoding: 'utf8' });

async function main() {
  psql(admin, `DROP DATABASE IF EXISTS ${name}`, `CREATE DATABASE ${name}`, `COMMENT ON DATABASE ${name} IS 'plyr-zig-test'`);
  execFileSync('psql', [database, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', path.resolve(__dirname, 'legacy_schema.sql')], { stdio: 'ignore' });
  execFileSync(path.resolve(__dirname, 'migrate'), [], { env: { ...process.env, DATABASE_URL: database }, stdio: 'ignore' });

  const owner = identity(), other = identity();
  other.did = `did:plc:${'b'.repeat(24)}`;
  const uri = `at://${owner.did}/fm.plyr.dev.track/3mtest`, cids = ['a', 'c'].map(letter => 'b' + letter.repeat(58));
  const publish = cid => psql(database, `INSERT INTO plyr_index.track_records (record_uri, record_cid, owner_did, collection, rkey, title, artist_name, file_type,
      record_created_at, audio_blob_cid, audio_blob_media_type, audio_blob_size, duration_seconds, deleted, commit_rev, indexed_at_us)
    VALUES ('${uri}', 'cid', '${owner.did}', 'fm.plyr.dev.track', '3mtest', 't', 'a', 'flac', 'now', '${cid}', 'audio/flac', 9, 61, FALSE, 'r', 1)
    ON CONFLICT (record_uri) DO UPDATE SET audio_blob_cid = EXCLUDED.audio_blob_cid`);
  cids.forEach(publish);
  psql(database, 'UPDATE plyr_catalog.track_versions SET size_bytes = 9, stored_at = now(), asked_at = now()');

  const documents = new Map([owner, other].map(account => [account.did, {
    id: account.did, verificationMethod: [{ id: `${account.did}#atproto`, type: 'Multikey', controller: account.did, publicKeyMultibase: account.multibase }], service: [],
  }]));
  const directory = http.createServer((request, response) => {
    const document = documents.get(decodeURIComponent(request.url.slice(1)));
    response.writeHead(document ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(document ?? {}));
  });
  await new Promise(resolve => directory.listen(0, '127.0.0.1', resolve));
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const secret = randomBytes(32).toString('hex');
  const environment = { ...process.env, MODE: 'jams', INDEX_MODE: 'disabled', PORT: String(port), JAM_REDIS_URL: process.env.UPLOAD_TEST_REDIS_URL || 'redis://127.0.0.1:6380/0', DATABASE_URL: database, TRACK_COLLECTION_NSID: 'fm.plyr.dev.track', LIST_COLLECTION_NSID: 'fm.plyr.dev.list', PROFILE_COLLECTION_NSID: 'fm.plyr.dev.actor.profile', LIKE_COLLECTION_NSID: 'fm.plyr.dev.like', PLC_DIRECTORY_URL: `http://127.0.0.1:${directory.address().port}`, UPLOAD_BASE_URL: 'https://audio.example', UPLOAD_CAPABILITY_SECRET: secret };
  assert.equal(new URL(environment.JAM_REDIS_URL).hostname, '127.0.0.1');
  for (const key of ['WORKER_DATABASE_URL', 'FLY_APP_NAME', 'FLY_PROCESS_GROUP', 'JAM_TEST_MODE', 'JAM_TEST_PDS_ORIGIN']) delete environment[key];
  const child = spawn(path.resolve(__dirname, '../zig-out/bin/plyr-backend'), [], { env: environment, stdio: ['ignore', 'ignore', 'inherit'] });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100 && !ready; attempt++) {
      try { ready = (await fetch(`${base}/health`)).ok; } catch {}
      if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready, 'local coordinator ready');
    const scope = { lxm: 'fm.plyr.dev.upload.authorize' };
    const ask = (token, recordUri = uri) => fetch(`${base}/v1/tracks/versions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recordUri, serviceToken: token }) });
    const response = await ask(serviceToken(owner, scope));
    assert.equal(response.status, 200);
    const answer = await response.json();
    assert.deepEqual(answer.versions.map(version => [version.blobCid, version.current]), [[cids[1], true], [cids[0], false]]);
    assert.equal(answer.usedBytes, 9);
    assert.equal(answer.roomBytes, 10 * 1024 ** 3);
    const [{ url, since, sizeBytes, durationSeconds, contentType, fileType, audioUrl }] = answer.versions.slice(1);
    assert.deepEqual([sizeBytes, durationSeconds, contentType, fileType, audioUrl], [9, 61, 'audio/flac', 'flac', null]);
    assert.ok(Math.abs(since - Date.now()) < 60_000);
    const [payload, signature] = url.slice('https://audio.example/v1/versions/'.length).split('.');
    assert.equal(signature, createHmac('sha256', secret).update(payload).digest('base64url'));
    const claim = JSON.parse(Buffer.from(payload, 'base64url'));
    assert.deepEqual([claim.version, claim.purpose, claim.file], [2, 'track-version', `audio/${cids[0]}`]);
    // someone else asking about this track, or with a token meant for something else
    assert.equal((await ask(serviceToken(other, scope))).status, 400);
    assert.equal((await ask(serviceToken(owner))).status, 403);
    assert.equal((await ask('')).status, 403);
    assert.equal((await ask(serviceToken(owner, scope), `at://${owner.did}/fm.plyr.dev.like/3mtest`)).status, 400);
    psql(database, `UPDATE plyr_index.track_records SET audio_space = 'at://space', audio_blob_cid = NULL, audio_blob_media_type = NULL, audio_blob_size = NULL`);
    assert.deepEqual((await (await ask(serviceToken(owner, scope))).json()).versions, []);
    console.log('track versions HTTP: listed for the artist alone, signed, and only while the track is public');
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => child.once('exit', resolve));
    await new Promise(resolve => directory.close(resolve));
    psql(admin, `DROP DATABASE ${name} WITH (FORCE)`);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
