import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { monthHeading, monthRail, railStops, tileHue, wallAlbum, wallDay, wallKey, wallMark, wallMonths, wallNote, wallScore, wallTiles, type WallItem } from '../src/catalog/wall.ts';
import { narrowBlock, wallRows, wideBlocks, type WallBlock } from '../src/catalog/wall-shape.ts';

const track = (title: string, at: string, extra: { album?: string; plays?: number; cover?: boolean } = {}) => ({
  object: 'track', id: title, record: { uri: `at://did:plc:a/fm.plyr.track/${title}`, cid: null, revision: null, collection: 'fm.plyr.track', rkey: title },
  metadata: { title, description: null, album: extra.album ?? null, duration_seconds: null, created_at: at },
  artist: { did: 'did:plc:a', profile: { handle: 'a', display_name: 'a', avatar_url: null } },
  media: extra.cover === false ? {} : { artwork: { url: `https://x.test/${title}` } }, access: { visibility: 'public' }, metrics: { play_count: extra.plays ?? 0, like_count: 0 }
}) as unknown as Track;

const names = (items: WallItem[]) => items.map(item => item.kind === 'track' ? item.track.metadata.title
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

/** `count` tracks in one month, the newest first; `plays` by place */
const month = (count: number, plays: Record<number, number> = {}, bare: number[] = []) => wallMonths(Array.from({ length: count }, (_, index) =>
  track(`t${index}`, `2026-05-${String(28 - index % 28).padStart(2, '0')}T12:00:00`, { plays: plays[index] ?? 1, cover: !bare.includes(index) })))[0]!;
const apart = (count: number) => wallTiles(month(count), ['more:2026-05']);
const drawn = (block: WallBlock) => block.spots.map(spot => `${names([spot.item])[0]}${spot.big ? '*' : ''}`);

/** every cell of the block is covered exactly once */
function full(block: WallBlock) {
  const cells = new Map<string, number>();
  for (const { col, row, wide, tall } of block.spots) for (let x = col; x < col + wide; x++) for (let y = row; y < row + tall; y++) cells.set(`${x},${y}`, (cells.get(`${x},${y}`) ?? 0) + 1);
  assert.equal(cells.size, block.cols * block.rows, `${block.spots.length} tiles leave a gap`);
  assert.ok([...cells].every(([key, times]) => times === 1 && Number(key.split(',')[0]) <= block.cols && Number(key.split(',')[1]) <= block.rows), `${block.spots.length} tiles overlap or spill`);
}

test('a month of any length packs with no gap, narrow or wide, and keeps every tile in order', () => {
  for (let count = 1; count <= 60; count++) {
    const items = apart(count);
    assert.equal(items.length, count);
    const narrow = narrowBlock(month(count), items, wallScore);
    full(narrow);
    assert.deepEqual(narrow.spots.map(spot => spot.item), items);
    const wide = wideBlocks(month(count), items, wallScore);
    wide.forEach(full);
    assert.deepEqual(wide.flatMap(block => block.spots.map(spot => spot.item)), items);
    assert.deepEqual(wide.map(block => block.more), wide.map((_, index) => index > 0));
    // one opened month never makes a row of tiny squares
    assert.ok(wide.every(block => block.cols <= 7));
  }
});

test('the most played cover is drawn big, and one with no cover only when nothing else can be', () => {
  assert.deepEqual(drawn(narrowBlock(month(3), wallTiles(month(3, { 1: 50 })), wallScore)), ['t0', 't1*', 't2']);
  assert.deepEqual(drawn(narrowBlock(month(4), wallTiles(month(4, { 3: 50 })), wallScore)), ['t0', 't1', 't2', 't3*']);
  assert.deepEqual(drawn(narrowBlock(month(3), wallTiles(month(3, { 0: 500 }, [0])), wallScore)), ['t0', 't1*', 't2']);
  assert.deepEqual(drawn(narrowBlock(month(1), wallTiles(month(1, {}, [0])), wallScore)), ['t0*']);
});

test('a long month stops at nine tiles, the last saying how many more, until it is opened', () => {
  assert.deepEqual(names(wallTiles(month(9))).at(-1), 't8');
  const tiles = wallTiles(month(28));
  assert.deepEqual(names(tiles), ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', '+20']);
  assert.equal(narrowBlock(month(28), tiles, wallScore).spots.at(-1)!.big, false);
  assert.equal(wideBlocks(month(28), tiles, wallScore)[0]!.spots.at(-1)!.big, false);
  assert.equal(wallTiles(month(28), [wallKey(tiles.at(-1)!)]).length, 28);
});

test("opening a day's import puts its tracks where the stack was", () => {
  const [december] = wallMonths([track('before', '2026-12-20T12:00:00'), ...days(12), track('after', '2026-12-02T12:00:00')]);
  const [, stack] = wallTiles(december!);
  assert.deepEqual(names(wallTiles(december!)), ['before', '{dec 19 ×12}', 'after']);
  const open = names(wallTiles(december!, [wallKey(stack!)]));
  assert.equal(open.length, 14);
  assert.deepEqual([open[0], open[1], open.at(-1)], ['before', 't0', 'after']);
});

test('rows come out near the size asked for, in order, and a short last one stays short', () => {
  const blocks = [5, 5, 2, 2, 4, 5, 4, 5, 3, 2, 3, 3].map((cols, index) => ({ cols, index }));
  const rows = wallRows(blocks, 9);
  assert.deepEqual(rows.flat(), blocks);
  const widths = rows.map(row => row.reduce((sum, block) => sum + block.cols, 0));
  assert.ok(widths.slice(0, -1).every(width => width >= 7 && width <= 12), widths.join());
  assert.deepEqual(wallRows([{ cols: 2 }], 9), [[{ cols: 2 }]]);
  assert.deepEqual(wallRows([], 9), []);
});

test('the day and month are the viewer\'s own, so a late upload stays on its evening', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/Chicago';
  try {
    const [late] = wallMonths([track('new year', '2027-01-01T04:15:00Z')]);
    assert.equal(late!.key, '2026-12');
    assert.equal(wallDay(late!.items[0]!), 31);
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

test('headings, notes and album pages', () => {
  assert.equal(monthHeading('2026-05'), 'May 2026');
  assert.deepEqual([track('a', '2026-05-01T12:00:00', { plays: 1 }), track('b', '2026-05-01T12:00:00', { plays: 1200 })].map(item => wallNote({ kind: 'track', track: item })), ['1 play', '1,200 plays']);
  const list = { id: 'alb_1', metadata: { name: 'covers ' } } as Parameters<typeof wallAlbum>[1] extends (infer L)[] | undefined ? L : never;
  assert.equal(wallAlbum('covers', [list]), list);
  assert.equal(wallAlbum('only you', [list]), undefined);
});
