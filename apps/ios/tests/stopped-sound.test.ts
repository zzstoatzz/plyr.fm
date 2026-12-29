import test from 'node:test';
import assert from 'node:assert/strict';
import { ASK_AGAIN_MS, STOPPED_MS, StoppedSound } from '../src/stopped-sound.ts';

/** The seconds, out of `length`, at which it asked. */
function asked(length: number, at: (second: number) => { position: number; sounding?: boolean; source?: number }) {
  const sound = new StoppedSound();
  return Array.from({ length }, (_, second) => second).filter(second => sound.tick(second * 1_000, { source: 1, sounding: true, ...at(second) }));
}

test('sound that stops partway is asked about, and again for as long as it lasts', () => {
  const first = 24 + STOPPED_MS / 1_000;
  assert.deepEqual(asked(first + 12, second => ({ position: Math.min(second, 24) })), [first, first + ASK_AGAIN_MS / 1_000]);
});

test('sound that moves, however slowly, is left alone', () => {
  assert.deepEqual(asked(60, second => ({ position: second * 0.2 })), []);
});

test('a short wait for the connection is left alone', () => {
  assert.deepEqual(asked(60, second => ({ position: second - second % 3 })), []);
});

test('paused or finished sound is left alone, and playing it again starts the wait over', () => {
  assert.deepEqual(asked(30, () => ({ position: 24, sounding: false })), []);
  assert.deepEqual(asked(10, second => ({ position: 24, sounding: second !== 3 })), [8]);
});

test('the next track waiting at the same place starts the wait over', () => {
  assert.deepEqual(asked(7, second => ({ position: 0, source: second < 3 ? 1 : 2 })), []);
});
