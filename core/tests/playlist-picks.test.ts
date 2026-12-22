import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaylistPicks, startingPicks, suggestionPick } from '../src/collections/playlist-picks.ts';
import type { PlaylistSuggestion, Track } from '../src/api.ts';

const track = (n: number, artist = n) => ({ id: `t${n}`, record: { uri: `at://did:plc:a/fm.plyr.track/${n}` }, metadata: { title: `song ${n}` },
  artist: { did: `did:plc:${artist}`, profile: { avatar_url: null } } }) as unknown as Track;
const reason = { list: null, track: null, tag: null };
const sounds = (n: number, liked_by: string[] = []): PlaylistSuggestion => ({ track: track(n), reason: { ...reason, kind: 'sound', track: { uri: 'x', title: 'song 1' } }, liked_by });
const tick = () => new Promise(done => setTimeout(done, 5));

function setup(answer: (query: any) => PlaylistSuggestion[] = () => []) {
  const asked: any[] = [];
  const picks = createPlaylistPicks({
    suggest: async query => { asked.push(query); return answer(query); },
    start: async () => startingPicks([track(1), track(2, 1), track(3)], [track(4)], [track(5)]),
    people: async () => new Map([['did:plc:ana', { did: 'did:plc:ana', name: 'ana', avatar: 'ana.png' }]]),
    viewer: 'did:plc:me'
  });
  const ids = () => picks.snapshot().picks.map(pick => pick.track.id);
  return { picks, asked, ids };
}

test('starts from you, one per artist, and asks nothing', async () => {
  const { picks, asked, ids } = setup();
  picks.update({ tracks: [], name: '', onlyYou: false });
  await tick();
  assert.deepEqual(ids(), ['t1', 't4', 't3', 't5']);
  assert.deepEqual(picks.snapshot().picks.map(pick => pick.why), ['you liked this', 'you follow them', 'you liked this', 'popular this month']);
  assert.deepEqual(asked, []);
});

test('an add fills its own place and the others stay put', async () => {
  const { picks, asked, ids } = setup(({ seeds }) => seeds.length === 1 ? [11, 12, 13, 14, 15, 16, 17].map(n => sounds(n)) : [21, 22].map(n => sounds(n)));
  picks.update({ tracks: [track(1)], name: 'mix', onlyYou: false });
  await tick();
  assert.deepEqual(ids(), ['t11', 't12', 't13', 't14', 't15', 't16']);
  picks.update({ tracks: [track(1), track(12)], name: 'mix', onlyYou: false });
  assert.deepEqual(ids(), ['t11', 't17', 't13', 't14', 't15', 't16'], 'at once, before the next answer');
  await tick();
  assert.deepEqual(ids(), ['t11', 't17', 't13', 't14', 't15', 't16']);
  assert.ok(asked[1].exclude.includes(track(11).record.uri));
  picks.update({ tracks: [track(1), track(12), track(13)], name: 'mix', onlyYou: false });
  assert.equal(ids()[2], 't21');
});

test('others puts the ones shown aside', async () => {
  const { picks, asked, ids } = setup(({ exclude }) => (exclude.length ? [31, 32] : [11, 12, 13, 14, 15, 16]).map(n => sounds(n)));
  picks.update({ tracks: [track(1)], name: '', onlyYou: false });
  await tick();
  picks.others();
  await tick();
  assert.deepEqual(ids(), ['t31', 't32']);
  assert.equal(asked[1].exclude.length, 6);
});

test('an only-you playlist sends neither its name, its owner, nor its only-you tracks', async () => {
  const { picks, asked } = setup(() => [sounds(9)]);
  const secret = { ...track(8), record: { uri: 'at://did:plc:me/space/x/y/did:plc:me/fm.plyr.track/8' } } as unknown as Track;
  picks.update({ tracks: [], name: 'for sam', onlyYou: true });
  picks.update({ tracks: [secret], name: 'for sam', onlyYou: true });
  await tick();
  assert.deepEqual(asked, []);
  picks.update({ tracks: [secret, track(1)], name: 'for sam', onlyYou: true });
  await tick();
  assert.deepEqual(asked, [{ seeds: [track(1).record.uri], exclude: [] }]);
});

test('says why in people where it can', () => {
  const people = new Map([['did:plc:ana', { did: 'did:plc:ana', name: 'ana', avatar: 'ana.png' }]]);
  const list = { uri: 'l', name: 'biking', owner: { did: 'd', handle: 'sam.test', display_name: null, avatar_url: 'sam.png' } };
  assert.deepEqual(suggestionPick(sounds(2, ['did:plc:x', 'did:plc:ana']), people).why, 'ana likes this');
  assert.deepEqual(suggestionPick(sounds(2), people).why, 'sounds like song 1');
  assert.deepEqual(suggestionPick({ ...sounds(2), reason: { ...reason, kind: 'list', list } }, people).why, 'in biking, by sam.test');
  assert.deepEqual(suggestionPick({ ...sounds(2), reason: { ...reason, kind: 'list', list, track: { uri: 'x', title: 'song 1' } } }, people).why, 'with song 1 in biking');
});
