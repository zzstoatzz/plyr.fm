import assert from 'node:assert/strict';
import test from 'node:test';
import { SLEEP_OFF, setSleepTimer, sleepChoices, sleepDue, sleepLabel, sleepRemaining } from '../src/sleep-timer.ts';

const minutes = (count: number) => count * 60_000;
const choice = (label: string) => sleepChoices.find(entry => entry.label === label)!;

test('off never pauses', () => {
  assert.equal(sleepDue(SLEEP_OFF, { now: Number.MAX_SAFE_INTEGER, trackId: 'a', currentTime: 100, duration: 100, playing: true }), false);
  assert.equal(sleepRemaining(SLEEP_OFF, 0), undefined);
});

test('a timed choice pauses at its deadline, whatever is playing', () => {
  const timer = setSleepTimer(choice('30 minutes'), 1_000, 'a');
  assert.deepEqual(timer, { kind: 'at', deadline: 1_000 + minutes(30) });
  assert.equal(sleepDue(timer, { now: minutes(30), trackId: 'b', currentTime: 0, duration: 0, playing: true }), false);
  assert.equal(sleepDue(timer, { now: 1_000 + minutes(30), trackId: 'c', currentTime: 0, duration: 0, playing: true }), true);
});

test('remaining time rounds up to whole minutes and shows hours', () => {
  const timer = setSleepTimer(choice('1 hour'), 0, undefined);
  assert.equal(sleepRemaining(timer, 0), '1h');
  assert.equal(sleepRemaining(timer, minutes(15) + 1), '45m');
  assert.equal(sleepRemaining(timer, minutes(60) - 1), '1m');
  assert.equal(sleepRemaining(timer, minutes(61)), '1m');
  assert.equal(sleepRemaining({ kind: 'at', deadline: minutes(75) }, 0), '1h 15m');
  assert.equal(sleepLabel(timer, minutes(59) + 30_000), 'Sleep timer, 1 minute left');
});

test('end of this track pauses just before the track ends', () => {
  const timer = setSleepTimer(choice('end of this track'), 0, 'a');
  assert.deepEqual(timer, { kind: 'track', trackId: 'a' });
  assert.equal(sleepDue(timer, { now: 0, trackId: 'a', currentTime: 120, duration: 200, playing: true }), false);
  assert.equal(sleepDue(timer, { now: 0, trackId: 'a', currentTime: 199.5, duration: 200, playing: true }), true);
  assert.equal(sleepDue(timer, { now: 0, trackId: 'a', currentTime: 0, duration: 0, playing: true }), false, 'an unknown length waits');
});

test('end of this track still pauses if the next track already started', () => {
  const timer = setSleepTimer(choice('end of this track'), 0, 'a');
  assert.equal(sleepDue(timer, { now: 0, trackId: 'b', currentTime: 0.3, duration: 180, playing: true }), true);
});

test('end of this track needs a track', () => {
  assert.deepEqual(setSleepTimer(choice('end of this track'), 0, undefined), SLEEP_OFF);
});

test('a player that pauses at the end itself is left to it, and the timer clears once it has', () => {
  const timer = setSleepTimer(choice('end of this track'), 0, 'a');
  const near = { now: 0, trackId: 'a', currentTime: 199.7, duration: 200, endHandled: true };
  assert.equal(sleepDue(timer, { ...near, playing: true }), false);
  assert.equal(sleepDue(timer, { ...near, currentTime: 200, playing: false }), true);
});

test('a repeated track that starts over counts as its end', () => {
  const timer = setSleepTimer(choice('end of this track'), 0, 'a');
  assert.equal(sleepDue(timer, { now: 0, trackId: 'a', currentTime: 0.2, previousTime: 198.5, duration: 200, playing: true }), true);
  assert.equal(sleepDue(timer, { now: 0, trackId: 'a', currentTime: 0.2, previousTime: 40, duration: 200, playing: true }), false, 'a seek back to the start is not the end');
});

test('the end-of-track timer shows no countdown text', () => {
  assert.equal(sleepRemaining({ kind: 'track', trackId: 'a' }, 0), undefined);
});
