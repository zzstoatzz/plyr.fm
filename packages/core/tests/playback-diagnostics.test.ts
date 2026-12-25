import test from 'node:test';
import assert from 'node:assert/strict';
import { clearPlaybackEvents, formatPlaybackEvents, playbackEvents, playbackTrail, recordPlayback, unnamed, urlHost } from '../src/playback-diagnostics.ts';

test('keeps only the most recent playback events', () => {
  clearPlaybackEvents();
  for (let index = 0; index < 100; index++) recordPlayback('load', { request: index }, index);
  assert.equal(playbackEvents().length, 80);
  assert.equal(playbackEvents()[0].fields.request, 20);
  clearPlaybackEvents();
});

test('reports a host, never the full URL with its signature', () => {
  assert.equal(urlHost('https://bucket.r2.cloudflarestorage.com/audio/a.mp3?X-Amz-Signature=secret'), 'bucket.r2.cloudflarestorage.com');
  assert.equal(urlHost('not a url'), null);
  assert.equal(urlHost(undefined), null);
});

test('formats a header line and one line per event, leaving out unset fields', () => {
  const text = formatPlaybackEvents([
    { at: Date.UTC(2026, 10, 13, 4, 0, 0), event: 'load', fields: { request: 1, signedIn: true, media: undefined } },
    { at: Date.UTC(2026, 10, 13, 4, 0, 6), event: 'early play expired', fields: {} },
  ], { platform: 'ios', authReady: false });
  assert.equal(text, [
    'platform=ios authReady=false',
    '2026-11-13T04:00:00.000Z load request=1 signedIn=true',
    '2026-11-13T04:00:06.000Z early play expired',
  ].join('\n'));
});

test('an only-you track\'s events name no server, record, file or title', () => {
  const text = playbackTrail(unnamed([
    { at: 0, event: 'load', fields: { request: 1, track: 'private' } },
    { at: 0, event: 'source attached', fields: { host: 'pds.example', elapsedMs: 5 } },
    { at: 0, event: 'gated answer', fields: { status: 200, host: 'pds.example', head: '49443303' } },
    { at: 0, event: 'load failed', fields: { error: 'Error: no file at file:///var/did:plc:abc/3k.wav for did:plc:abc|3k' } },
  ]), 0);
  assert.equal(text, '-0.0s load request=1 track=private | -0.0s source attached elapsedMs=5 | -0.0s gated answer status=200'
    + ' | -0.0s load failed error=Error: no file at (address) for (account)');
});

test('a trail is the newest events on one line, timed back from now, cut from the oldest end', () => {
  const events = [
    { at: 1_000, event: 'load', fields: { request: 1, media: undefined } },
    { at: 2_500, event: 'source attached', fields: { host: 'audio.example' } },
    { at: 17_500, event: 'startup stalled', fields: { playing: false } },
  ];
  assert.equal(playbackTrail(events, 18_000), '-17.0s load request=1 | -15.5s source attached host=audio.example | -0.5s startup stalled playing=false');
  assert.equal(playbackTrail(events, 18_000, 60), '-0.5s startup stalled playing=false');
  assert.equal(playbackTrail([], 18_000), '');
});
