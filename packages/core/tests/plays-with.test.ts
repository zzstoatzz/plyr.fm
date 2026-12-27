import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { playsWith } from '../src/track-access.ts';
import { slowQueue, song } from './fixtures/slow-queue.ts';

const onlyYou = (name: string, did = song(name).artist.did): Track => {
  const track = song(name);
  return { ...track, artist: { ...track.artist, did }, record: { ...track.record, uri: `at://${did}/space/fm.plyr.audio/self/${did}/fm.plyr.track/${name}` }, access: { visibility: 'private' } };
};
const [one, two, mine, other] = [song('one'), song('two'), onlyYou('mine'), onlyYou('other')];

test('a list holding both kinds plays only the kind that was pressed', () => {
  assert.deepEqual(playsWith(two, [mine, one, other, two]), { tracks: [one, two], at: 1 });
  assert.deepEqual(playsWith(other, [mine, one, other, two]), { tracks: [mine, other], at: 1 });
  assert.deepEqual(playsWith(mine, [mine, onlyYou('theirs', 'did:plc:b')]), { tracks: [mine], at: 0 });
});

test('a track pressed outside its list, or with none, plays alone', () => {
  assert.deepEqual(playsWith(one), { tracks: [one], at: 0 });
  assert.deepEqual(playsWith(one, [two, mine]), { tracks: [one], at: 0 });
});

test('a track listed twice plays from the one pressed', () => {
  const again = { ...one };
  assert.equal(playsWith(again, [one, two, again]).at, 2);
});

test("the account queue takes a public track pressed on the you page, only-you tracks and all", async () => {
  const tab = slowQueue([song('before')]);
  try {
    await tab.start();
    const wall = [mine, one, other, two];
    assert.throws(() => tab.model.play(one, wall, 'your uploads'), /private queue/, 'the whole wall is refused');
    const { tracks, at } = playsWith(one, wall);
    tab.model.play(tracks[at]!, tracks, 'your uploads');
    await tab.settle();
    assert.equal(tab.screen().title, 'one');
    assert.deepEqual(tab.remote().queue.map(entry => entry.uri), [one.record.uri, two.record.uri]);
    assert.deepEqual(tab.errors, []);
  } finally { tab.stop(); }
});
