import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { monthRail, packMonth, railStops, tileHue, wallMark, wallMonths, wallTiles, type WallItem } from '../src/catalog/wall.ts';

const track = (title: string, at: string, extra: { album?: string; plays?: number } = {}) => ({
  object: 'track', id: title, record: { uri: `at://did:plc:a/fm.plyr.track/${title}`, cid: null, revision: null, collection: 'fm.plyr.track', rkey: title },
  metadata: { title, description: null, album: extra.album ?? null, duration_seconds: null, created_at: at },
  artist: { did: 'did:plc:a', profile: { handle: 'a', display_name: 'a', avatar_url: null } },
  media: {}, access: { visibility: 'public' }, metrics: { play_count: extra.plays ?? 0, like_count: 0 }
}) as unknown as Track;

const names = (items: WallItem[]) => items.map(item => item.kind === 'track' ? `${item.track.metadata.title}${item.big ? '*' : ''}`
  : item.kind === 'album' ? `[${item.name} ×${item.tracks.length}]` : item.kind === 'batch' ? `{${item.label} ×${item.tracks.length}}` : `+${item.count}`);
const days = (count: number, day = '2026-12-19') => Array.from({ length: count }, (_, index) => track(`t${index}`, `${day}T${String(23 - index % 24).padStart(2, '0')}:00:00`));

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

test('a month leads with its most played track on a big tile only where the rows still come out full', () => {
  const titles = (count: number, plays: number[]) => wallMonths(Array.from({ length: count }, (_, index) => track(`t${index}`, `2026-05-${String(index + 1).padStart(2, '0')}T12:00:00`, { plays: plays[index] ?? 1 })))[0]!;
  assert.deepEqual(names(wallTiles(titles(6, [3, 63]))), ['t1*', 't0', 't2', 't3', 't4', 't5']);
  // five tiles with a big one would leave a gap: no big tile
  assert.deepEqual(names(wallTiles(titles(5, [3, 63]))), ['t0', 't1', 't2', 't3', 't4']);
  assert.ok(names(wallTiles(titles(3, [9, 9, 9]))).every(name => !name.endsWith('*')));
  assert.ok(names(wallTiles(titles(6, [0, 0, 0, 0, 0, 0]))).every(name => !name.endsWith('*')));
});

test('a long month shows three rows and a tile for the rest until it is opened', () => {
  const month = wallMonths(Array.from({ length: 30 }, (_, index) => track(`t${index}`, `2026-05-${String(index + 1).padStart(2, '0')}T12:00:00`, { plays: index === 7 ? 90 : 1 })))[0]!;
  assert.deepEqual(names(wallTiles(month)), ['t7*', 't0', 't1', 't2', 't3', '+25']);
  assert.equal(wallTiles(month, true).length, 30);
  const unplayed = wallMonths(Array.from({ length: 12 }, (_, index) => track(`t${index}`, `2026-05-${String(index + 1).padStart(2, '0')}T12:00:00`)))[0]!;
  assert.deepEqual(names(wallTiles(unplayed)), ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', '+4']);
});

test("a day's burst of uploads outside an album folds into one stack; a few on one day stay apart", () => {
  const [month] = wallMonths([track('before', '2026-12-20T12:00:00'), ...days(40), track('after', '2026-12-02T12:00:00'), ...days(4, '2026-12-01')]);
  assert.deepEqual(names(month!.items), ['before', '{dec 19 ×40}', 'after', 't0', 't1', 't2', 't3']);
  assert.equal(month!.count, 46);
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
  const blocks = packMonth(wallTiles(month!));
  assert.deepEqual(blocks.map(block => block.kind === 'feature' ? ['feature', ...names([block.big]), ...names(block.side)] : ['row', ...names(block.items)]),
    [['feature', 'd*', 'a', 'b'], ['row', 'c', 'e', 'f']]);
});

test('a stack shows the access every track in it shares, and none when they differ', () => {
  const badge = (item: Track) => item.metadata.title.startsWith('mine') ? { label: 'only you' } : item.metadata.title.startsWith('link') ? { label: 'with the link' } : undefined;
  const mark = (...titles: string[]) => wallMark(wallMonths(titles.map((title, index) => track(title, `2026-05-0${index + 1}T12:00:00`, { album: 'lp' })))[0]!.items[0]!, badge)?.label;
  assert.equal(mark('mine 1', 'mine 2'), 'only you');
  assert.equal(mark('mine 1', 'open'), undefined);
  assert.equal(mark('open', 'mine 1'), undefined);
  assert.equal(mark('mine 1', 'link'), undefined);
  assert.equal(mark('mine 1'), 'only you');
  assert.equal(wallMark({ kind: 'more', month: '2026-05', count: 3 }, badge), undefined);
});

test('the lettered tile keeps the same colour for the same title', () => {
  assert.equal(tileHue('freight train'), tileHue('freight train'));
  assert.ok(tileHue('freight train') >= 0 && tileHue('freight train') < 360);
});

test('a press on an empty month lands on the closest one with uploads', () => {
  const rail = monthRail([track('a', '2026-11-02T12:00:00'), track('b', '2026-07-02T12:00:00')], new Date(2026, 11, 20));
  assert.deepEqual(rail.map(month => month.short), ['dec', 'nov', 'oct', 'sep', 'aug', 'jul']);
  // september sits two from both; it goes to the newer
  assert.deepEqual(railStops(rail), [1, 1, 1, 1, 5, 5]);
  assert.deepEqual(railStops([]), []);
});
