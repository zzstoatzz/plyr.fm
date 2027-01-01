import test from 'node:test';
import assert from 'node:assert/strict';
import { afterSilence, SILENT_MS } from '../src/silent-start.ts';

test('a song that stays silent with the app awake is loaded again', () => {
  assert.equal(afterSilence({ waitedMs: SILENT_MS + 200, paused: false }), 'again');
});

test('a phone that slept through the wait never starts a song by itself', () => {
  assert.equal(afterSilence({ waitedMs: 402_000, paused: false }), 'stop');
});

test('a song paused from the lock screen before it was heard stays paused', () => {
  assert.equal(afterSilence({ waitedMs: SILENT_MS, paused: true }), 'stop');
});
