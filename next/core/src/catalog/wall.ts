import type { Track } from '../api.ts';

/** One tile on the you page's cover wall: a track, or an album's tracks uploaded in the same month folded into one stack. */
export type WallItem =
  | { kind: 'track'; track: Track; big: boolean }
  | { kind: 'album'; name: string; tracks: Track[] };

export interface WallMonth { key: string; label: string; count: number; items: WallItem[] }
export interface RailMonth { key: string; label: string; short: string; year: number; count: number; weight: number }
/** A three-column native grid can't pack a 2×2 tile by itself, so the layout comes in blocks. */
export type WallBlock = { kind: 'row'; items: WallItem[] } | { kind: 'feature'; big: WallItem; side: WallItem[] };

const NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** months with at least this many tiles give their most played track a big tile */
const BIG_FROM = 4;

/** a track's month on the wall, in local time: `2026-12` */
export const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
export const monthLabel = (key: string) => `${NAMES[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;
export const wallKey = (item: WallItem) => item.kind === 'track' ? item.track.record.uri : `album:${item.name}:${item.tracks[0]!.record.uri}`;

/** Months newest first, in the order the tracks are given (the you page passes them newest first). */
export function wallMonths(tracks: Track[]): WallMonth[] {
  const months = new Map<string, Track[]>();
  for (const track of tracks) {
    const key = monthKey(new Date(track.metadata.created_at));
    const list = months.get(key);
    if (list) list.push(track); else months.set(key, [track]);
  }
  return [...months].map(([key, list]) => ({ key, label: monthLabel(key), count: list.length, items: monthItems(list) }));
}

function monthItems(tracks: Track[]): WallItem[] {
  const byAlbum = new Map<string, Track[]>();
  for (const track of tracks) {
    const album = track.metadata.album?.trim();
    if (album) byAlbum.set(album, [...byAlbum.get(album) ?? [], track]);
  }
  const items: WallItem[] = [];
  const placed = new Set<string>();
  for (const track of tracks) {
    const album = track.metadata.album?.trim();
    const group = album ? byAlbum.get(album)! : undefined;
    if (group && group.length > 1) {
      if (!placed.has(album!)) items.push({ kind: 'album', name: album!, tracks: group });
      placed.add(album!);
    } else items.push({ kind: 'track', track, big: false });
  }
  if (items.length >= BIG_FROM) {
    const top = items.reduce<Extract<WallItem, { kind: 'track' }> | undefined>((best, item) =>
      item.kind === 'track' && item.track.metrics.play_count > 0 && (!best || item.track.metrics.play_count > best.track.metrics.play_count) ? item : best, undefined);
    // the big tile leads its month, so a phone's grid draws it first with the next two beside it
    if (top) { top.big = true; items.splice(items.indexOf(top), 1); items.unshift(top); }
  }
  return items;
}

/** Every month from the first upload to now, newest first, with how busy each was (0–1), for the rail beside the wall. */
export function monthRail(tracks: Track[], now = new Date()): RailMonth[] {
  if (!tracks.length) return [];
  const counts = new Map<string, number>();
  let first = now;
  for (const track of tracks) {
    const date = new Date(track.metadata.created_at);
    if (date < first) first = date;
    const key = monthKey(date);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const most = Math.max(...counts.values());
  const rail: RailMonth[] = [];
  for (let year = now.getFullYear(), month = now.getMonth(); year > first.getFullYear() || (year === first.getFullYear() && month >= first.getMonth());) {
    const key = monthKey(new Date(year, month, 1));
    const count = counts.get(key) ?? 0;
    rail.push({ key, label: monthLabel(key), short: NAMES[month]!.slice(0, 3), year, count, weight: count / most });
    if (--month < 0) { month = 11; year--; }
  }
  return rail;
}

/** Rows of `columns` tiles; a big tile takes two columns and two rows with up to two tiles stacked beside it. */
export function packMonth(items: WallItem[], columns = 3): WallBlock[] {
  const blocks: WallBlock[] = [];
  const rest = [...items];
  const bigAt = rest.findIndex(item => item.kind === 'track' && item.big);
  const big = bigAt >= 0 ? rest.splice(bigAt, 1)[0]! : undefined;
  if (big && columns >= 3) blocks.push({ kind: 'feature', big, side: rest.splice(0, 2) });
  else if (big) rest.unshift(big);
  for (let index = 0; index < rest.length; index += columns) blocks.push({ kind: 'row', items: rest.slice(index, index + columns) });
  return blocks;
}

/** A steady hue per title, for the lettered tile a track without a cover gets. */
export function tileHue(text: string): number {
  let hue = 7;
  for (const char of text) hue = (hue * 31 + char.codePointAt(0)!) % 360;
  return hue;
}
