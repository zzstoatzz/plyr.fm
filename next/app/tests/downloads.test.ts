import assert from 'node:assert/strict';
import test from 'node:test';
import type { Artist, Playback, Track } from '@plyr/next-core/api';
import { attachmentUrl, downloadAllowed, downloadFilename, prepareDownload } from '../src/downloads/model.ts';
import { parseDownloadManifest } from '@plyr/next-core/downloads/manifest';

const track: Track = { object: 'track', id: 'track', record: { uri: 'at://did:plc:artist/fm.plyr.track/song', cid: 'revision', revision: null, collection: 'fm.plyr.track', rkey: 'song' }, metadata: { title: 'a/b: song', artist_name: 'artist', description: null, album: null, duration_seconds: 1, created_at: '2026-11-12T00:00:00Z' }, artist: { did: 'did:plc:artist', profile: { handle: 'artist.test', display_name: 'artist', avatar_url: null } }, media: {}, access: { visibility: 'public', download_policy: 'open' }, metrics: { play_count: 0, like_count: 0 } };
const playback: Playback = { object: 'playback', track_id: track.id, record: { uri: track.record.uri, cid: 'revision' }, availability: { status: 'available', delivery: { url: 'https://media.test/audio.wav', media_type: 'audio/wav' } } };
const artist: Artist = { object: 'artist', did: track.artist.did, handle: 'artist.test', display_name: 'artist', bio: null, avatar_url: null, support_url: 'https://support.test/artist' };
const read = { track: async () => track, playback: async () => playback, artist: async () => artist };

test('downloads require a known allowed preference and public listening', () => {
  for (const policy of [undefined, null, '', 'future', 'off']) assert.equal(downloadAllowed({ ...track, access: { visibility: 'public', download_policy: policy } }), false);
  for (const patch of [{ visibility: 'private' as const }, { visibility: 'supporters' as const }, { gate: { type: 'signed-in' } }, { space_uri: 'at://space' }]) assert.equal(downloadAllowed({ ...track, access: { ...track.access, ...patch } }), false);
  assert.ok(downloadAllowed({ ...track, access: { visibility: 'unlisted', download_policy: 'ask' } }));
  assert.ok(downloadAllowed({ ...track, access: { visibility: 'public', download_policy: 'supporters' } }));
});

test('supporter admission requires a matching fresh effective track after the decision', async () => {
  const supported: Track = { ...track, access: { visibility: 'public', download_policy: 'supporters' } };
  await assert.rejects(prepareDownload(track.id, track.record.uri, { ...read, track: async () => supported }), /authorize/);
  for (const changed of [{ ...supported, record: { ...supported.record, cid: 'changed' } }, { ...supported, access: { visibility: 'private' as const, download_policy: 'supporters' } }, { ...supported, access: { visibility: 'public' as const, download_policy: 'off' } }, { ...supported, access: { ...supported.access, gate: { type: 'owner' } } }]) {
    let reads = 0, bytes = 0;
    await assert.rejects(prepareDownload(track.id, track.record.uri, { ...read, track: async () => ++reads === 1 ? supported : changed,
      authorize: async record => { assert.equal(record.cid, track.record.cid); return { guard() {}, begin() {} }; },
      playback: async () => { bytes++; return playback; } }), /changed/);
    assert.equal(bytes, 0); assert.equal(reads, 2);
  }
});
test('current playback must belong to the exact current record revision', async () => {
  assert.equal((await prepareDownload(track.id, track.record.uri, read)).filename, 'artist - ab song.wav');
  for (const patch of [{ record: { ...playback.record, cid: 'other' } }, { availability: { status: 'gated' as const } }, { record: { ...playback.record, uri: 'at://other' } }]) await assert.rejects(prepareDownload(track.id, track.record.uri, { ...read, playback: async () => ({ ...playback, ...patch }) }));
  await assert.rejects(prepareDownload(track.id, track.record.uri, { ...read, track: async () => ({ ...track, access: { visibility: 'public', download_policy: 'off' } }) }));
  await assert.rejects(prepareDownload(track.id, track.record.uri, { ...read, track: async () => { throw new Error('moderation unavailable'); } }));
});
test('ask uses an existing safe support destination without making payment mandatory', async () => {
  const ask = { ...read, track: async () => ({ ...track, access: { ...track.access, download_policy: 'ask' } }) };
  assert.equal((await prepareDownload(track.id, track.record.uri, ask)).support, artist.support_url);
  assert.equal((await prepareDownload(track.id, track.record.uri, { ...ask, artist: async () => ({ ...artist, support_url: 'javascript:alert(1)' }) })).support, null);
});
test('attachment routing is limited to the published service contract', () => {
  const path = '/media/' + 'a'.repeat(64) + '/12345678-1234-4123-8123-123456789abc';
  assert.equal(attachmentUrl('https://media.plyr.fm' + path), 'https://media.plyr.fm' + path + '?download=1');
  assert.equal(attachmentUrl('https://plyr-next-audio.n8-3e9.workers.dev' + path), 'https://media.plyr.fm' + path + '?download=1');
  for (const url of ['https://other.test' + path, 'https://media.plyr.fm/other', 'https://media.plyr.fm' + path + '?other=1']) assert.equal(attachmentUrl(url), undefined);
  assert.ok(!downloadFilename(track, 'text/html').endsWith('.html'));
});

test('Unicode filenames fit native filesystem component limits without splitting characters', () => {
  const filename = downloadFilename({ ...track, metadata: { ...track.metadata, title: '🎵'.repeat(120) } }, 'audio/wav');
  assert.ok(new TextEncoder().encode(filename).byteLength <= 184);
  assert.match(filename, /🎵\.wav$/u);
});

test('processed service downloads bind both choices to the published media path', async () => {
  const source = 'https://media.plyr.fm/media/' + 'a'.repeat(64) + '/12345678-1234-4123-8123-123456789abc';
  // the worker's manifest still names the upload origin it was published under
  const stored = source.replace('https://media.plyr.fm', 'https://plyr-next-audio.n8-3e9.workers.dev');
  const value = { processed: true, playback: { url: stored, contentType: 'audio/mpeg', sizeBytes: 1000 }, original: { url: stored + '/original', contentType: 'audio/flac', fileType: 'flac', sizeBytes: 2000 } };
  const manifest = parseDownloadManifest(value, source);
  const serviceRead = { ...read, playback: async () => ({ ...playback, availability: { status: 'available' as const, delivery: { url: source, media_type: 'audio/mpeg' } } }), manifest: async () => manifest };
  const prepared = await prepareDownload(track.id, track.record.uri, serviceRead);
  assert.equal(prepared.source, source); assert.equal(prepared.filename, 'artist - ab song.mp3');
  assert.equal(prepared.original?.source, source + '/original'); assert.equal(prepared.original?.attachment, source + '/original');
  assert.equal(prepared.original?.filename, 'artist - ab song.flac'); assert.equal(prepared.original?.sizeBytes, 2000);
  assert.equal(downloadFilename(track, 'audio/aiff'), 'artist - ab song.aiff');
  assert.equal((await prepareDownload(track.id, track.record.uri, { ...serviceRead, manifest: async () => ({ ...manifest, processed: false }) })).original, undefined);
  let manifestReads = 0;
  await assert.rejects(prepareDownload(track.id, track.record.uri, { ...serviceRead, track: async () => ({ ...track, access: { ...track.access, download_policy: 'off' } }), manifest: async () => { manifestReads++; return manifest; } }));
  assert.equal(manifestReads, 0);
  for (const invalid of [null, [], { ...value, processed: undefined }, { ...value, processed: 'true' }, { ...value, original: { ...value.original, url: 'https://other.test/original' } }, { ...value, playback: { ...value.playback, url: source + '?download=1' } }, { ...value, original: { ...value.original, sizeBytes: 1.5 } }, { ...value, original: { ...value.original, contentType: 'text/html' } }]) assert.throws(() => parseDownloadManifest(invalid, source));
});
test('a record from the legacy app with a bare file type downloads with a real MIME type', async () => {
  const legacy = { ...read, playback: async () => ({ ...playback, availability: { status: 'available' as const, delivery: { url: 'https://media.test/audio.mp3', media_type: 'mp3' } } }) };
  const prepared = await prepareDownload(track.id, track.record.uri, legacy);
  assert.equal(prepared.mime, 'audio/mpeg');
  assert.equal(prepared.filename, 'artist - ab song.mp3');
  await assert.rejects(prepareDownload(track.id, track.record.uri, { ...read, playback: async () => ({ ...playback, availability: { status: 'available' as const, delivery: { url: 'https://media.test/x', media_type: 'html' } } }) }), /no downloadable audio/);
});
