import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COS, JamBowl, SIN } from '../src/jam-bowl.ts';

const crowd = (count: number) => Array.from({ length: count }, (_, at) => `did:plc:${at}`);
function settled(bowl: JamBowl, about: string) {
  let seconds = 0;
  while (bowl.step(1 / 60)) { seconds += 1 / 60; assert.ok(seconds < 20, `${about}: comes to rest`); }
  return seconds;
}
function check(bowl: JamBowl, width: number, height: number, about: string) {
  let covered = 0;
  for (const [at, m] of bowl.marbles.entries()) {
    const y = m.y * COS - m.z * SIN - bowl.bowl.height * COS;
    assert.ok(Math.abs(m.x) + m.r < width / 2 + m.r * 0.15 && Math.abs(y) < height / 2, `${about}: marble ${at} is on screen`);
    for (const o of bowl.marbles.slice(at + 1)) assert.ok(Math.hypot(m.x - o.x, m.y - o.y, m.z - o.z) > (m.r + o.r) * 0.94, `${about}: ${m.id} and ${o.id} don't run through each other`);
    covered += Math.PI * m.r ** 2 / width / height;
  }
  assert.ok(covered > 0.24, `${about}: only ${Math.round(covered * 100)}% of the bowl is used`);
}

test('marbles land, fill the bowl and come to rest, whoever comes and goes', () => {
  for (const [width, height] of [[362, 560], [1140, 680]]) {
    const bowl = new JamBowl();
    bowl.resize(width, height);
    for (const count of [1, 2, 3, 6, 12, 20, 9, 2]) {
      bowl.people(crowd(count));
      const about = `${count} in ${width}×${height}`;
      settled(bowl, about);
      assert.equal(bowl.marbles.length, count, about);
      check(bowl, width, height, about);
      for (const m of bowl.marbles) assert.ok(Math.abs(m.q[3]) > 0.9999, `${about}: every picture ends up facing you, not ${m.q}`);
    }
  }
});

test('the first people are simply there; a newcomer falls in, lit up, and nudges the others', () => {
  const bowl = new JamBowl();
  bowl.resize(380, 560); bowl.people(crowd(3));
  assert.ok(bowl.marbles.every(m => !m.glow && m.y < bowl.bowl.height * 3));
  settled(bowl, 'three');
  const before = bowl.marbles.map(m => m.x);
  bowl.people(crowd(4));
  assert.equal(bowl.marbles[3].glow, 1);
  assert.ok(bowl.marbles[3].y * COS > 280, 'starts above the screen');
  settled(bowl, 'four');
  assert.ok(bowl.marbles.slice(0, 3).some((m, at) => Math.abs(m.x - before[at]) > 5));
});

test('without motion everyone is where they end up at once, and a resize keeps them', () => {
  const bowl = new JamBowl();
  bowl.resize(380, 560); bowl.people(crowd(6)); bowl.finish();
  assert.equal(bowl.resting, true); assert.equal(bowl.step(1), false);
  bowl.resize(1140, 680); assert.equal(bowl.resting, false);
  settled(bowl, 'resized'); check(bowl, 1140, 680, 'resized');
});
