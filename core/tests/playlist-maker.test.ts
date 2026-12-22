import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaylistMaker, type PlaylistWriter } from '../src/collections/playlist-maker.ts';
import type { Track } from '../src/api.ts';

const track = (n: number) => ({ id: `t${n}`, record: { uri: `at://did:plc:a/fm.plyr.track/${n}` }, artist: { did: `did:plc:${n}` } }) as unknown as Track;
const tick = () => new Promise(done => setTimeout(done, 5));

function setup(start?: Parameters<typeof createPlaylistMaker>[0]['start']) {
  const calls: unknown[][] = [], problems: string[] = [];
  let hold: Promise<void> | undefined, broken = false;
  const step = async (...call: unknown[]) => { calls.push(call); await hold; if (broken) throw new Error('down'); };
  const writer = (onlyYou: boolean): PlaylistWriter => ({
    create: async (name, first) => { await step('create', onlyYou, name, first.id); return { uri: 'at://me/list/1', id: 'pls_1' }; },
    add: (uri, tracks) => step('add', uri, tracks.map(item => item.id)),
    rename: (uri, name) => step('rename', uri, name)
  });
  const maker = createPlaylistMaker({ writer, failed: (_, doing) => { problems.push(doing); }, start });
  return { maker, calls, problems, pause() { const gate = Promise.withResolvers<void>(); hold = gate.promise; return () => { hold = undefined; gate.resolve(); }; }, broken: (value: boolean) => { broken = value; } };
}

test('nothing is saved until the first track, and what is added meanwhile goes in one write', async () => {
  const { maker, calls, pause } = setup();
  maker.rename('winter');
  maker.keepName();
  assert.deepEqual(calls, []);
  const go = pause();
  maker.add(track(1)); maker.add(track(2)); maker.add(track(3)); maker.add(track(2));
  assert.equal(maker.snapshot().tracks.length, 3, 'shown at once');
  go();
  await tick();
  assert.deepEqual(calls, [['create', false, 'winter', 't1'], ['add', 'at://me/list/1', ['t2', 't3']]]);
  assert.deepEqual([maker.snapshot().made?.id, maker.snapshot().saving], ['pls_1', false]);
});

test('a playlist started without a name gets one, and takes the name typed later', async () => {
  const { maker, calls } = setup();
  maker.choose(true);
  maker.add(track(1));
  maker.choose(false);
  maker.rename('found it');
  maker.keepName();
  await tick();
  assert.deepEqual(calls, [['create', true, 'untitled playlist', 't1'], ['rename', 'at://me/list/1', 'found it']]);
  maker.rename('  ');
  maker.keepName();
  await tick();
  assert.equal(calls.length, 2, 'a cleared field leaves the name it had');
});

test('a track that could not be saved comes back out and can be added again', async () => {
  const { maker, calls, problems, broken } = setup({ made: { uri: 'at://me/list/7', id: 'pls_7' }, name: 'old' });
  maker.add(track(1));
  await tick();
  broken(true);
  maker.add(track(2));
  await tick();
  assert.deepEqual(maker.snapshot().tracks.map(item => item.id), ['t1']);
  maker.rename('newer');
  maker.keepName();
  await tick();
  assert.equal(maker.snapshot().name, 'newer', 'what was typed stays');
  broken(false);
  maker.keepName();
  await tick();
  assert.deepEqual(calls.slice(-2), [['rename', 'at://me/list/7', 'newer'], ['rename', 'at://me/list/7', 'newer']]);
  maker.add(track(2));
  await tick();
  assert.deepEqual(problems, ['add', 'rename']);
  assert.deepEqual(calls.at(-1), ['add', 'at://me/list/7', ['t2']]);
});
