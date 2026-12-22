import type { AtlasData, AtlasPoint } from '@plyr/next-core/atlas/types';

export interface MockData {
  atlas: AtlasData;
  know: Record<string, { name: string; avatar?: string; likes: string[] }>;
  likes: string[];
  lists: { name: string; did: string; by: string; avatar?: string; ids: string[] }[];
}
export interface Pick { id: string; kind: 'list' | 'sound' | 'known' | 'likes'; reason: string; face?: string; score: number }

export const didOf = (id: string) => 'did:plc:' + id.slice(4).split('.')[0];
const me = 'did:plc:xbtmt2zjwlrfegqvch7fboei';
const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const squash = (text: string) => clean(text).replaceAll(' ', '');
const skip = new Set(['mix', 'the', 'and', 'for', 'music', 'songs', 'playlist', 'new', 'late', 'night', 'my', 'test', 'good', 'best']);

/** What goes with the tracks already in the playlist, or, before there are any, with its name, a spot on the map, or you. */
export function picksFor(data: MockData, seeds: string[], name: string, region?: number, limit = 5): Pick[] {
  const points = new Map(data.atlas.points.map(p => [String(p.id), p]));
  const all = new Map<string, Pick[]>();
  const put = (id: string, pick: Omit<Pick, 'id'>) => { if (!seeds.includes(id) && points.has(id)) all.set(id, [...(all.get(id) ?? []), { id, ...pick }]); };
  const title = (id: string) => points.get(id)?.title ?? '';
  const liked = new Set(data.likes);

  if (seeds.length) {
    for (const list of data.lists) {
      const shared = seeds.filter(id => list.ids.includes(id));
      if (!shared.length || list.did === me) continue;
      for (const id of list.ids) put(id, { kind: 'list', score: 2.4 * shared.length, reason: `with ${title(shared.at(-1)!)} in ${list.name}`, face: list.avatar });
    }
    const placed = seeds.flatMap(id => points.get(id) ?? []);
    for (const p of data.atlas.points) {
      let near: AtlasPoint | undefined, best = Infinity;
      for (const s of placed) { const d = Math.hypot(p.x - s.x, p.y - s.y); if (d < best) { best = d; near = s; } }
      if (near && best < 0.14) put(String(p.id), { kind: 'sound', score: 2.2 * Math.exp(-best / 0.06), reason: `sounds like ${near.title}` });
    }
  } else if (region !== undefined) {
    for (const p of data.atlas.points) if (p.clusterCoarse === region && p.core) put(String(p.id), { kind: 'sound', score: Math.log(1 + p.plays + 4 * p.likes) / 3, reason: `${p.plays} plays` });
  } else if (clean(name)) {
    const words = clean(name).split(' ').filter(word => word.length > 2 && !skip.has(word));
    const whole = squash(name);
    const hit = (text: string) => words.some(word => squash(text).includes(word)) || (squash(text).length > 3 && whole.includes(squash(text)));
    for (const list of data.lists) if (list.did !== me && hit(list.name)) for (const id of list.ids) put(id, { kind: 'list', score: 2.5, reason: `in ${list.name}, by ${list.by}`, face: list.avatar });
    for (const p of data.atlas.points) if (hit(p.title)) put(String(p.id), { kind: 'sound', score: 1.2, reason: 'the name matches' });
    // a name only a few playlists share still leads somewhere: what sounds like the tracks they hold
    const found = [...all.keys()].flatMap(id => points.get(id) ?? []);
    for (const p of data.atlas.points) for (const s of found) {
      const d = Math.hypot(p.x - s.x, p.y - s.y);
      if (d > 0 && d < 0.1 && !all.get(String(p.id))?.some(pick => pick.kind === 'sound')) put(String(p.id), { kind: 'sound', score: Math.exp(-d / 0.05), reason: `sounds like ${s.title}` });
    }
  } else {
    for (const [i, id] of data.likes.slice(0, 30).entries()) put(id, { kind: 'likes', score: 2 - i / 30, reason: 'you liked this' });
    for (const p of data.atlas.points) if (data.know[didOf(String(p.id))] && !liked.has(String(p.id))) put(String(p.id), { kind: 'known', score: 1 + Math.log(1 + p.likes) / 2, reason: 'you follow them' });
  }
  // people you know: who made it, or who liked it. a nudge once there is something else to go on
  const fans = new Map<string, string>();
  for (const [did, person] of Object.entries(data.know)) for (const id of person.likes) if (didOf(id) !== did) fans.set(id, did);
  const scored = [...all].map(([id, reasons]) => {
    const fan = fans.get(id) && data.know[fans.get(id)!];
    if (fan && (seeds.length || region !== undefined)) reasons = [...reasons, { id, kind: 'known', score: 1.3, reason: `${fan.name} likes this`, face: fan.avatar }];
    const top = reasons.toSorted((a, b) => b.score - a.score)[0];
    return { ...top, score: reasons.reduce((sum, r) => sum + r.score, 0) + (data.know[didOf(id)] ? 0.4 : 0) };
  }).sort((a, b) => b.score - a.score);
  // one per artist, and no more than two for the same kind of reason until the rest run out
  const out: Pick[] = [], artists = new Set<string>(), said = new Set<string>();
  for (const cap of [2, 99]) for (const pick of scored) {
    if (out.length >= limit) break;
    if (artists.has(didOf(pick.id)) || (cap === 2 && pick.kind === 'list' && said.has(pick.reason)) || out.filter(o => o.kind === pick.kind).length >= cap) continue;
    artists.add(didOf(pick.id)); said.add(pick.reason); out.push(pick);
  }
  return out;
}
