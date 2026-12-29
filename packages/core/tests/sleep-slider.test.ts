import assert from 'node:assert/strict';
import test from 'node:test';
import { SLEEP_MAX, SLEEP_MIN, dragSleep, moonPath, sleepMinutesAt, sleepPosition, sleepWords } from '../src/sleep-slider.ts';

/** Moves a finger from `from` to `to` at a steady speed, sampled 60 times a second, starting on the thumb. */
function drag(minutes: number, travel: number, speed: number, width = 290) {
  const start = sleepPosition(minutes) * width, step = Math.sign(travel) * speed / 60;
  const seen = [minutes];
  let x = start;
  for (let moved = 0; moved < Math.abs(travel); moved += Math.abs(step)) {
    x += step;
    seen.push(dragSleep(seen.at(-1)!, { x, dx: step, speed, grab: 0, width }));
  }
  return seen;
}

test('every minute has its own place on the slider', () => {
  for (let minutes = SLEEP_MIN; minutes <= SLEEP_MAX; minutes++) assert.equal(Math.round(sleepMinutesAt(sleepPosition(minutes))), minutes);
});

test('a slow finger passes every minute one at a time, wherever it starts', () => {
  // the last few points before an end cover more ground, so 300 and 350 are tried heading away from it
  for (const [from, travel] of [[5, 40], [30, 40], [107, 40], [203, 40], [203, -40], [300, -40], [350, -40]] as const) {
    const shown = drag(from, travel, 40).map(Math.round);
    assert.equal(shown.at(-1), from + travel / 4);
    shown.reduce((before, after) => { assert.ok(Math.abs(after - before) <= 1, `${before} to ${after}`); return after; });
  }
});

test('a quick finger keeps the thumb under it', () => {
  const landed = drag(5, 200, 800).at(-1)!;
  assert.ok(Math.abs(sleepPosition(landed) * 290 - 200) < 15, String(landed));
});

test('both ends are in reach, even for a slow finger', () => {
  for (const width of [220, 290]) for (const speed of [40, 200, 800]) {
    assert.equal(Math.round(drag(107, width, speed, width).at(-1)!), SLEEP_MAX);
    assert.equal(Math.round(drag(107, -width, speed, width).at(-1)!), SLEEP_MIN);
  }
});

test('a slow finger near the end speeds up without a jump', () => {
  const shown = drag(203, 100, 40);
  shown.reduce((before, after) => { assert.ok(after - before < 12, `${before} to ${after}`); return after; });
});

test('the thumb never moves against the finger', () => {
  // the finger is far ahead of the thumb, then turns back quickly
  assert.ok(dragSleep(60, { x: 250, dx: -5, speed: 900, grab: 0, width: 290 }) <= 60);
  assert.ok(dragSleep(200, { x: 40, dx: 5, speed: 900, grab: 0, width: 290 }) >= 200);
});

test('the moon fills up and lengths read as words', () => {
  assert.notEqual(moonPath(5, 24), moonPath(360, 24));
  assert.equal(moonPath(360, 24), 'M0 -24A24 24 0 0 1 0 24A24 24 0 0 1 0 -24Z');
  assert.equal(sleepWords(5), '5 minutes');
  assert.equal(sleepWords(61), '1 hour 1 minute');
  assert.equal(sleepWords(120), '2 hours');
});
