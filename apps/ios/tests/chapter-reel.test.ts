import assert from 'node:assert/strict';
import test from 'node:test';
import { drawnAt, pace, restsOn } from '../src/chapter-reel.ts';

test('a chapter rests exactly in the middle and holds on before the next one', () => {
  assert.equal(drawnAt(4, 10), 4);
  assert.ok(drawnAt(4.25, 10) < 4.25);
  assert.ok(drawnAt(4.75, 10) > 4.75);
  assert.ok(Math.abs(drawnAt(4.4999, 10) - drawnAt(4.5001, 10)) < 0.01);
});

test('it never draws a step backwards as the thumb moves on', () => {
  let was = -Infinity;
  for (let at = -2; at <= 11; at += 0.01) { const now = drawnAt(at, 10); assert.ok(now >= was); was = now; }
});

test('past either end it gives a little, never as far as another chapter', () => {
  assert.ok(drawnAt(-2, 10) > -0.5 && drawnAt(-2, 10) < 0);
  assert.ok(drawnAt(11, 10) < 9.5 && drawnAt(11, 10) > 9);
});

test('a slow thumb goes one by one and a quick one at most three times as far', () => {
  assert.equal(pace(-120), 1);
  assert.equal(pace(9000), 3);
  assert.equal(pace(-9000), 3);
});

test('a flick up rolls on to a later chapter and stops at the last', () => {
  assert.equal(restsOn(3, 0, 10), 3);
  assert.ok(restsOn(3, -500, 10) > 3);
  assert.equal(restsOn(3, -9000, 10), 9);
  assert.equal(restsOn(3, 9000, 10), 0);
});
