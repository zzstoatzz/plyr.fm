import assert from 'node:assert/strict';
import test from 'node:test';
import { marqueePlan } from '../src/marquee.ts';

test('text that fits stays still', () => {
  assert.equal(marqueePlan(200, 350), null);
  assert.equal(marqueePlan(350.5, 350), null);
});

test('reduced motion and unmeasured boxes never move', () => {
  assert.equal(marqueePlan(900, 350, true), null);
  assert.equal(marqueePlan(900, 0), null);
});

test('overflowing text travels its own width plus the gap, at one speed for every name', () => {
  const short = marqueePlan(400, 350)!;
  const long = marqueePlan(800, 350)!;
  assert.equal(short.distance, 400 + short.gap);
  assert.equal(long.distance, 800 + long.gap);
  assert.equal(short.holdMs, long.holdMs);
  assert.ok(Math.abs(short.travelMs / short.distance - long.travelMs / long.distance) < 0.01);
});
