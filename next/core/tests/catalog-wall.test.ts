import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { monthRail, packMonth, tileHue, wallMonths, type WallItem } from '../src/catalog/wall.ts';

const track = (title: string, at: string, extra: { album?: string; plays?: number } = {}) => ({
  object: 'track', id: title, record: { uri: `at://did:plc:a/fm.plyr.track/${title}`, cid: null, revision: null, collection: 'fm.plyr.track', rkey: title },
  metadata: { title, description: null, album: extra.album ?? null, duration_seconds: null, created_at: at },
  artist: { did: 'did:plc:a', profile: { handle: 'a', display_name: 'a', avatar_url: null } },
  media: {}, access: { visibility: 'public' }, metrics: { play_count: extra.plays ?? 0, like_count: 0 }
}) as unknown as Track;

const names = (items: WallItem[]) => items.map(item => item.kind === 'track' ? `${item.track.metadata.title}${item.big ? '*' : ''}` : `[${item.name} ×${item.tracks.length}]`);

test('groups by month, newest first, keeping the given order inside a month', () => {
  const months = wallMonths([
    track('song 3', '2026-12-19T03:43:00'), track('freight train', '2026-12-17T12:00:00'),
    track('11/28/26', '2026-11-29T12:00:00')
  ]);
  assert.deepEqual(months.map(month => [month.label, month.count]), [['december 2026', 2], ['november 2026', 1]]);
  assert.deepEqual(names(months[0]!.items), ['song 3', 'freight train']);
});

test("an album's tracks from the same month fold into one stack where the first of them sits", () => {
  const [month] = wallMonths([
    track('song 3', '2026-12-19T12:00:00', { album: 'elastic arts' }),
    track('freight train', '2026-12-17T12:00:00'),
    track('song 2', '2026-12-16T12:00:00', { album: 'elastic arts' }),
    track('lone', '2026-12-15T12:00:00', { album: 'covers' })
  ]);
  assert.deepEqual(names(month!.items), ['[elastic arts ×2]', 'freight train', 'lone']);
  assert.equal(month!.count, 4);
});

test('the same album in two months makes two stacks, not one', () => {
  const months = wallMonths([
    track('a', '2026-05-02T12:00:00', { album: 'covers' }), track('b', '2026-05-01T12:00:00', { album: 'covers' }),
    track('c', '2026-03-31T12:00:00', { album: 'covers' }), track('d', '2026-03-02T12:00:00', { album: 'covers' })
  ]);
  assert.deepEqual(months.map(month => names(month.items)), [['[covers ×2]'], ['[covers ×2]']]);
});

test('busy months lead with their most played track on a big tile; quiet ones and unplayed ones never do', () => {
  const [busy] = wallMonths(['a', 'b', 'c', 'd'].map((title, index) => track(title, `2026-05-0${index + 1}T12:00:00`, { plays: [3, 63, 20, 0][index] })));
  assert.deepEqual(names(busy!.items), ['b*', 'a', 'c', 'd']);
  const [quiet] = wallMonths(['a', 'b', 'c'].map((title, index) => track(title, `2026-05-0${index + 1}T12:00:00`, { plays: 9 })));
  assert.ok(names(quiet!.items).every(name => !name.endsWith('*')));
  const [silent] = wallMonths(['a', 'b', 'c', 'd'].map((title, index) => track(title, `2026-05-0${index + 1}T12:00:00`)));
  assert.ok(names(silent!.items).every(name => !name.endsWith('*')));
});

test('the rail covers every month from the first upload to now, empty ones included', () => {
  const rail = monthRail([track('a', '2026-12-17T12:00:00'), track('b', '2026-12-01T12:00:00'), track('c', '2026-09-20T12:00:00')], new Date(2026, 11, 21));
  assert.deepEqual(rail.map(month => [month.key, month.count, month.weight]), [['2026-12', 2, 1], ['2026-11', 0, 0], ['2026-10', 0, 0], ['2026-09', 1, 0.5]]);
  assert.deepEqual(monthRail([]), []);
});

test('the rail crosses years', () => {
  const rail = monthRail([track('a', '2025-11-04T12:00:00')], new Date(2026, 1, 3));
  assert.deepEqual(rail.map(month => month.key), ['2026-02', '2026-01', '2025-12', '2025-11']);
});

test('packing puts the big tile first with two beside it, then rows of three', () => {
  const [month] = wallMonths(['a', 'b', 'c', 'd', 'e', 'f'].map((title, index) => track(title, `2026-05-0${index + 1}T12:00:00`, { plays: title === 'd' ? 50 : 1 })));
  const blocks = packMonth(month!.items);
  assert.deepEqual(blocks.map(block => block.kind === 'feature' ? ['feature', ...names([block.big]), ...names(block.side)] : ['row', ...names(block.items)]),
    [['feature', 'd*', 'a', 'b'], ['row', 'c', 'e', 'f']]);
});

test('the lettered tile keeps the same colour for the same title', () => {
  assert.equal(tileHue('freight train'), tileHue('freight train'));
  assert.ok(tileHue('freight train') >= 0 && tileHue('freight train') < 360);
});
