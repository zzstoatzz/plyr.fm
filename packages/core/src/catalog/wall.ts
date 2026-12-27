import type { ListSummary, Track } from '../api.ts';
import { trackCover } from '../artwork.ts';
import { isPrivateTrack } from '../track-access.ts';

/**
 * One tile on the you page's cover wall: a track; an album's tracks from the same month folded into one stack; a day's
 * burst of uploads (a bulk import) folded the same way; or, at the end of a month shown short, how many more it holds.
 */
export type WallItem =
  | { kind: 'track'; track: Track }
  | { kind: 'album'; name: string; tracks: Track[] }
  | { kind: 'batch'; day: string; label: string; tracks: Track[] }
  | { kind: 'more'; month: string; count: number };

export interface WallMonth { key: string; label: string; count: number; items: WallItem[] }
export interface RailMonth { key: string; label: string; short: string; year: number; count: number; weight: number }

const NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
/** this many uploads outside an album on one day fold into one stack */
const BURST = 5;
/** a month shows at most this many tiles until it's opened */
const SHORT = 9;

/** a track's month on the wall, in local time: `2026-12` */
export const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
/** a short heading: `Dec 2026` */
export const monthHeading = (key: string) => { const name = NAMES[Number(key.slice(5)) - 1]!; return `${name[0]!.toUpperCase()}${name.slice(1, 3)} ${key.slice(0, 4)}`; };
export const monthLabel = (key: string) => `${NAMES[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;
export function wallKey(item: WallItem): string {
  if (item.kind === 'track') return item.track.record.uri;
  if (item.kind === 'album') return `album:${item.name}:${item.tracks[0]!.record.uri}`;
  return item.kind === 'batch' ? `batch:${item.day}` : `more:${item.month}`;
}
/** the tracks a tile stands for */
export const wallTracks = (item: WallItem): Track[] => item.kind === 'track' ? [item.track] : item.kind === 'more' ? [] : item.tracks;
/** A tile's access mark: a track's own, or the one every track in a stack shares. A mixed stack has none; its rows carry theirs. */
export function wallMark<Mark extends { label: string }>(item: WallItem, badge: (track: Track) => Mark | undefined): Mark | undefined {
  const [first, ...rest] = wallTracks(item);
  const mark = first && badge(first);
  return mark && rest.every(track => badge(track)?.label === mark.label) ? mark : undefined;
}
const dayKey = (date: Date) => `${monthKey(date)}-${String(date.getDate()).padStart(2, '0')}`;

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
  const byDay = new Map<string, Track[]>();
  for (const track of tracks) {
    const album = track.metadata.album?.trim();
    if (album) byAlbum.set(album, [...byAlbum.get(album) ?? [], track]);
    else {
      const day = dayKey(new Date(track.metadata.created_at));
      byDay.set(day, [...byDay.get(day) ?? [], track]);
    }
  }
  const items: WallItem[] = [];
  const placed = new Set<string>();
  for (const track of tracks) {
    const album = track.metadata.album?.trim();
    const day = dayKey(new Date(track.metadata.created_at));
    const group = album ? byAlbum.get(album)! : byDay.get(day)!;
    if (album ? group.length > 1 : group.length >= BURST) {
      const key = album ? `album:${album}` : `day:${day}`;
      if (!placed.has(key)) items.push(album ? { kind: 'album', name: album, tracks: group }
        : { kind: 'batch', day, label: `${NAMES[Number(day.slice(5, 7)) - 1]!.slice(0, 3)} ${Number(day.slice(8))}`, tracks: group });
      placed.add(key);
    } else items.push({ kind: 'track', track });
  }
  return items;
}

/**
 * The tiles a month draws. A long month stops short with a "more" tile, and a day's burst stays one stack, until each is
 * opened (`opened` holds their keys); its tracks then take its place.
 */
export function wallTiles(month: WallMonth, opened: readonly string[] = []): WallItem[] {
  const items = month.items.flatMap((item): WallItem[] =>
    item.kind === 'batch' && opened.includes(wallKey(item)) ? item.tracks.map(track => ({ kind: 'track', track })) : [item]);
  if (items.length <= SHORT || opened.includes(wallKey({ kind: 'more', month: month.key, count: 0 })) || items.length > month.items.length) return items;
  return [...items.slice(0, SHORT - 1), { kind: 'more', month: month.key, count: items.length - SHORT + 1 }];
}

/** The line under a tile's name: how many times a track was played, or how much a stack holds. */
export function wallNote(item: WallItem): string {
  const count = (number: number, word: string) => `${number.toLocaleString()} ${word}${number === 1 ? '' : 's'}`;
  if (item.kind === 'more') return 'show all';
  if (item.kind !== 'track') return count(item.tracks.length, 'track');
  return isPrivateTrack(item.track) ? '' : count(item.track.metrics.play_count, 'play');
}

/** The album a stack is from, when it has a page of its own; an only-you album has none. */
export const wallAlbum = (name: string, albums: ListSummary[] | undefined) => albums?.find(list => list.metadata.name?.trim() === name);

/** The day of the month a tile was uploaded, for its corner; a stack's newest. */
export const wallDay = (item: WallItem) => item.kind === 'more' ? undefined : new Date(wallTracks(item)[0]!.metadata.created_at).getDate();

/** How much a tile deserves to be drawn big: its plays, and never a tile with no cover while another has one. */
export const wallScore = (item: WallItem) => {
  const tracks = wallTracks(item);
  return (tracks.some(track => trackCover(track)) ? 1 : -1e9) + tracks.reduce((sum, track) => sum + track.metrics.play_count, 0);
};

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

/** For each month on the rail, the index of the closest one with uploads (the newer of two as close): where a press there lands. */
export function railStops(rail: RailMonth[]): number[] {
  const busy = rail.flatMap((month, index) => month.count ? [index] : []);
  return rail.map((_, index) => busy.reduce((best, stop) => Math.abs(stop - index) < Math.abs(best - index) ? stop : best, busy[0] ?? 0));
}

/** A steady hue per title, for the lettered tile a track without a cover gets. */
export function tileHue(text: string): number {
  let hue = 7;
  for (const char of text) hue = (hue * 31 + char.codePointAt(0)!) % 360;
  return hue;
}
