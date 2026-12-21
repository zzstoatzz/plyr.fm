import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlaybackClock, createSettler, createStableActions, sameData } from '../src/playback-settle.ts';

const track = { id: 'trk_a', metadata: { title: 'a' } };

function snapshot(overrides: Record<string, unknown> = {}) {
  // a provider render: fresh arrays, objects and closures every time, same data
  return {
    current: track, queue: [track], index: 0, devices: [], elsewhere: undefined,
    status: { playing: true, duration: 180, isBuffering: false, error: null },
    play: () => {}, seek: () => {},
    ...overrides,
  };
}

test('a status tick with nothing else new keeps the playback value it had', () => {
  const settle = createSettler<ReturnType<typeof snapshot>>();
  const first = settle(snapshot());
  for (let tick = 0; tick < 20; tick++) assert.equal(settle(snapshot()), first);
});

test('a real change hands out a new value', () => {
  const settle = createSettler<ReturnType<typeof snapshot>>();
  const first = settle(snapshot());
  const paused = settle(snapshot({ status: { playing: false, duration: 180, isBuffering: false, error: null } }));
  assert.notEqual(paused, first);
  assert.equal(paused.status.playing, false);
  assert.notEqual(settle(snapshot({ index: 1 })), paused);
  assert.notEqual(settle(snapshot({ current: { ...track, id: 'trk_b' } })), paused);
});

test('an action appearing or going away counts as a change', () => {
  assert.equal(sameData({ pauseAtEnd: () => {} }, { pauseAtEnd: () => {} }), true);
  assert.equal(sameData({ pauseAtEnd: () => {} }, { pauseAtEnd: undefined }), false);
});

test('class instances compare by identity, not by their fields', () => {
  const date = new Date(0);
  assert.equal(sameData(date, date), true);
  assert.equal(sameData(new Date(0), new Date(0)), false);
});

test('stable actions keep one identity and call the newest function', () => {
  let latest = { seek: (seconds: number) => `old ${seconds}` };
  const action = createStableActions(() => latest);
  const seek = action('seek');
  latest = { seek: (seconds: number) => `new ${seconds}` };
  assert.equal(action('seek'), seek);
  assert.equal(seek(4), 'new 4');
});

test('a wrapper whose action went away does nothing instead of throwing', () => {
  let latest: { pauseAtEnd?: (id: string | null) => void } = { pauseAtEnd: () => {} };
  const pauseAtEnd = createStableActions(() => latest)('pauseAtEnd');
  latest = {};
  assert.doesNotThrow(() => pauseAtEnd(null));
});

test('the clock tells its listeners only when the position moves', () => {
  const clock = createPlaybackClock(0);
  let heard = 0;
  const stop = clock.subscribe(() => heard++);
  clock.set(0);
  clock.set(0.25);
  clock.set(0.25);
  clock.set(0.5);
  assert.equal(heard, 2);
  assert.equal(clock.get(), 0.5);
  stop();
  clock.set(1);
  assert.equal(heard, 2);
});

test('a tick that keeps coming back late reads as a stall, once', async () => {
  const { StallWatch, describeStall } = await import('../src/stall-watch.ts');
  const watch = new StallWatch();
  let now = 0;
  const step = (gap: number, foreground = true) => { now += gap; return watch.tick(now, foreground); };
  step(1000);
  for (let tick = 0; tick < 30; tick++) assert.equal(step(1050), undefined);
  // the thread spends three fifths of its time elsewhere: taps queue behind it
  const busy = [step(2500), step(2500), step(2500), step(2500), step(2500), step(2500), step(2500), step(2500)].find(Boolean);
  assert.ok(busy);
  assert.match(describeStall(busy), /^app busy \d+\.\ds of 10s, longest 1\.5s$/);
  for (let tick = 0; tick < 20; tick++) assert.equal(step(2500), undefined, 'quiet for five minutes after a report');
});

test('one long block is a stall, but time in the background is not', async () => {
  const { StallWatch } = await import('../src/stall-watch.ts');
  const watch = new StallWatch();
  watch.tick(0, true);
  assert.equal(watch.tick(60_000, false), undefined);
  assert.equal(watch.tick(61_000, true), undefined);
  assert.ok(watch.tick(65_500, true));
});
