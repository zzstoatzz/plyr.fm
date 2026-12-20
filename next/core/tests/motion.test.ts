import assert from 'node:assert/strict';
import test from 'node:test';
import { motionCssVars, settleTime, springAt, springCss, springEase, springPhysics, springs } from '../src/motion/springs.ts';
import { crossfadeTiming, lerpBox, morphFrame, morphKeyframes, type Box } from '../src/motion/morph.ts';

const near = (a: number, b: number, tolerance = 1e-6) => assert.ok(Math.abs(a - b) < tolerance, `${a} vs ${b}`);

test('every spring starts at 0 and comes to rest at 1', () => {
  for (const spring of Object.values(springs)) {
    near(springAt(spring, 0), 0);
    near(springAt(spring, settleTime(spring)), 1, 0.003);
    const { easing } = springEase(spring);
    near(easing(0), 0);
    assert.equal(easing(1), 1);
  }
});

test('bounce decides overshoot: snap never passes 1, soft does', () => {
  const peak = (name: keyof typeof springs) => Math.max(...Array.from({ length: 400 }, (_, i) => springAt(name, i / 200)));
  assert.ok(peak('snap') <= 1 + 1e-9);
  assert.ok(peak('soft') > 1.01);
});

test('the tuned duration is roughly how long the spring takes to look done', () => {
  for (const spring of Object.values(springs)) {
    const seconds = settleTime(spring);
    assert.ok(seconds > spring.duration * 0.6 && seconds < spring.duration * 2.2, `${seconds} for ${spring.duration}`);
  }
});

test('physics: stiffness and damping match the requested duration and bounce', () => {
  const { stiffness, damping, mass, dampingRatio } = springPhysics('settle');
  assert.equal(mass, 1);
  near(Math.sqrt(stiffness), 2 * Math.PI / springs.settle.duration);
  near(dampingRatio, 1 - springs.settle.bounce);
  near(damping, 2 * dampingRatio * Math.sqrt(stiffness));
});

test('css curve is a linear() easing ending at 1, and the root gets every token', () => {
  const { duration, easing } = springCss('settle');
  assert.match(easing, /^linear\(0, .*, 1\)$/);
  assert.equal(duration, springEase('settle').duration);
  const vars = motionCssVars();
  for (const name of ['snap', 'settle', 'soft']) {
    assert.ok(vars[`--spring-${name}`].startsWith('linear('));
    assert.match(vars[`--spring-${name}-ms`], /^\d+ms$/);
  }
  assert.equal(vars['--fade-calm'], '220ms');
});

const pill: Box = { x: 160, y: 300, width: 56, height: 56, radius: 28 };
const card: Box = { x: 16, y: 280, width: 360, height: 76, radius: 20 };

test('a morph starts exactly over the old shape and ends at rest on the new one', () => {
  const start = morphFrame(pill, card, 0);
  near(card.x + start.translateX, pill.x);
  near(card.y + start.translateY, pill.y);
  near(card.width * start.scaleX, pill.width);
  near(card.height * start.scaleY, pill.height);
  const end = morphFrame(pill, card, 1);
  assert.deepEqual([end.translateX, end.translateY, end.scaleX, end.scaleY], [0, 0, 1, 1]);
  near(end.radiusX, 20);
});

test('corners stay round while scaling: drawn radius equals the interpolated radius on both axes', () => {
  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    const frame = morphFrame(pill, card, p);
    const radius = lerpBox(pill, card, p).radius!;
    near(frame.radiusX * frame.scaleX, radius);
    near(frame.radiusY * frame.scaleY, radius);
  }
});

test('keyframes run on the spring with linear offsets, and fades sit inside the morph', () => {
  const { duration, frames } = morphKeyframes(pill, card, 'settle', 20);
  assert.equal(frames.length, 21);
  assert.equal(frames[0].offset, 0);
  assert.equal(frames[20].offset, 1);
  assert.equal(frames[20].transform, 'translate(0px, 0px) scale(1, 1)');
  const { leave, arrive } = crossfadeTiming(duration);
  assert.ok(leave.duration < arrive.delay + arrive.duration);
  assert.ok(arrive.delay + arrive.duration <= duration);
});
