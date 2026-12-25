import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createSliderDrag } from '../src/slider-drag.ts';

function slider(context: TestContext) {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const ends: number[] = [];
  let renewed = 0;
  const drag = createSliderDrag(value => ends.push(value), () => { renewed++; });
  return { drag, ends, wait: (ms: number) => context.mock.timers.tick(ms), renewed: () => renewed };
}

test('a drag the slider ends itself is left alone', context => {
  const { drag, ends, wait, renewed } = slider(context);
  drag.touch(); drag.start(1); drag.move(5); drag.lift(); drag.end();
  wait(20_000);
  assert.deepEqual([ends, renewed()], [[], 0]);
});

test('a drag that was never announced ends once the finger is up and the thumb is still', context => {
  const { drag, ends, wait, renewed } = slider(context);
  drag.touch(); drag.move(5); wait(900); drag.lift(); wait(100); drag.move(6); wait(100);
  assert.deepEqual(ends, []);
  wait(60);
  assert.deepEqual([ends, renewed()], [[6], 0]);
});

test('an announced drag whose end is lost lands, and the slider is renewed', context => {
  const { drag, ends, wait, renewed } = slider(context);
  drag.touch(); drag.start(1); drag.move(5); drag.lift(); wait(2_000);
  assert.deepEqual([ends, renewed()], [[5], 1]);
});

test('a drag that lost the finger’s lift too still lands, and is renewed later', context => {
  const { drag, ends, wait, renewed } = slider(context);
  drag.touch(); drag.start(1); drag.move(5); wait(2_000);
  assert.deepEqual([ends, renewed()], [[5], 0]);
  wait(8_000);
  assert.deepEqual([ends, renewed()], [[5], 1]);
});

test('a finger resting on the thumb carries on where it was', context => {
  const { drag, ends, wait, renewed } = slider(context);
  drag.touch(); drag.start(1); drag.move(5); wait(3_000); drag.move(9); drag.lift(); drag.end(); wait(20_000);
  assert.deepEqual([ends, renewed()], [[5], 0]); // the slider's own end reports 9
});

test('a drag left hanging does not hide behind the next touch', context => {
  const { drag, wait, renewed } = slider(context);
  drag.touch(); drag.start(1); drag.lift(); wait(100);
  drag.touch(); drag.move(7); drag.lift(); wait(2_000);
  assert.equal(renewed(), 1);
});
