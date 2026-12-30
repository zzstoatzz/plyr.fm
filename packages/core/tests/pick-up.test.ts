import test from 'node:test';
import assert from 'node:assert/strict';
import { PICK_UP_DELAYS_MS, PickUp, type PickUpLoad } from '../src/pick-up.ts';

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function player(answers: PickUpLoad[]) {
  const said: string[] = [];
  const state = { wanted: true, said, lasts: [] as boolean[] };
  return Object.assign(state, {
    on: {
      wanted: () => state.wanted,
      waiting: () => {},
      load: async (last: boolean) => { state.lasts.push(last); said.push('load'); return answers.shift() ?? 'failed'; },
      resume: async () => { said.push('resume'); },
      giveUp: () => { said.push('gave up'); },
      dropped: () => { said.push('dropped'); },
    },
  });
}

test('a song that broke off goes on once its audio loads again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pickUp = new PickUp(), here = player(['failed', 'ready']);
  void pickUp.start('ice', 5, here.on);
  assert.equal(pickUp.active, true);
  for (const delay of PICK_UP_DELAYS_MS.slice(0, 2)) { t.mock.timers.tick(delay); await settle(); }
  assert.deepEqual(here.said, ['load', 'load', 'resume']);
  assert.equal(pickUp.active, false);
});

test('a pause during the wait ends it at once, and nothing plays later', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pickUp = new PickUp(), here = player(['ready']);
  void pickUp.start('ice', 5, here.on);
  here.wanted = false;
  pickUp.stop();
  await settle();
  assert.deepEqual(here.said, ['dropped']);
  t.mock.timers.tick(120_000); await settle();
  assert.deepEqual(here.said, ['dropped']);
});

test('a pause, another device or a jam during the load keeps it silent', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pickUp = new PickUp(), here = player([]);
  here.on.load = async () => { here.wanted = false; return 'ready'; };
  void pickUp.start('ice', 5, here.on);
  t.mock.timers.tick(PICK_UP_DELAYS_MS[0]); await settle();
  assert.deepEqual(here.said, ['dropped']);
});

test('another song loading over it ends it without a word', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pickUp = new PickUp(), here = player(['superseded']);
  void pickUp.start('ice', 5, here.on);
  t.mock.timers.tick(PICK_UP_DELAYS_MS[0]); await settle();
  assert.deepEqual(here.said, ['load']);
});

test('it runs out of tries, the last one speaks for itself, and only then', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pickUp = new PickUp(), here = player([]);
  void pickUp.start('ice', 5, here.on);
  for (const delay of PICK_UP_DELAYS_MS) { t.mock.timers.tick(delay); await settle(); }
  assert.deepEqual(here.lasts, [false, false, false, false, false, true]);
  assert.equal(here.said.at(-1), 'gave up');
});

test('a file that breaks at the same place every time runs out; one that got further starts over', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pickUp = new PickUp();
  for (const delay of PICK_UP_DELAYS_MS) {
    const here = player(['ready']);
    void pickUp.start('ice', 5, here.on);
    t.mock.timers.tick(delay); await settle();
    assert.deepEqual(here.said, ['load', 'resume']);
  }
  const spent = player(['ready']);
  void pickUp.start('ice', 6, spent.on);
  await settle();
  assert.deepEqual(spent.said, ['gave up']);
  const further = player(['ready']);
  void pickUp.start('ice', 30, further.on);
  t.mock.timers.tick(PICK_UP_DELAYS_MS[0]); await settle();
  assert.deepEqual(further.said, ['load', 'resume']);
});

test('word that the connection is back skips the rest of the wait', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pickUp = new PickUp(), here = player(['ready']);
  pickUp.now();
  void pickUp.start('ice', 5, here.on);
  pickUp.now();
  await settle();
  assert.deepEqual(here.said, ['load', 'resume']);
});
