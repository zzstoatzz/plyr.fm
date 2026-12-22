import { neighborhoods, type Neighborhood } from '@plyr/next-core/atlas/neighborhoods';
import { NAMES, nearest, NODE, nodeField, nodeSizes, spread, TOO_SMALL, weights, type NodeField } from '@plyr/next-core/atlas/nodes';
import { clamp01, fadeIn, fadeOut } from '@plyr/next-core/atlas/palette';
import { fog, hueStep, type Fog } from '@plyr/next-core/atlas/sky';
import type { AtlasArtist, AtlasData } from '@plyr/next-core/atlas/types';
import { viewScale, type AtlasView } from '@plyr/next-core/atlas/view';

/** what the map derives from the data once, before any frame */
export interface PreparedAtlas {
  data: AtlasData;
  /** where each track sits, once near-identical ones are parted */
  xs: Float32Array;
  ys: Float32Array;
  /** the tracks, then the people */
  field: NodeField;
  hues: Uint8Array;
  people: AtlasArtist[];
  regions: Neighborhood[];
  groups: Neighborhood[];
  /** the catalog's extent, which the middle of the screen stays over */
  bounds: { x0: number; x1: number; y0: number; y1: number };
}

export function prepareAtlas(data: AtlasData): PreparedAtlas {
  const { points, artists } = data;
  const { x: xs, y: ys } = spread(points.map(p => p.x), points.map(p => p.y));
  const loud = weights(points);
  const most = Math.max(1, ...artists.map(a => a.count));
  // a face for everyone with a few tracks here; a single track is already its own cover
  const people = artists.filter(a => a.count >= 5);
  const hues = Uint8Array.from(xs, (x, i) => hueStep(x, ys[i]));
  const core = points.map(p => p.core);
  return {
    data, xs, ys, hues, people,
    field: nodeField([
      ...points.map((_, i) => ({ x: xs[i], y: ys[i], weight: loud[i], round: false })),
      ...people.map(a => ({ x: a.cx, y: a.cy, weight: Math.sqrt(a.count / most), round: true }))
    ]),
    regions: neighborhoods(data.clusters.coarse, xs, ys, points.map(p => p.clusterCoarse), core, hues),
    groups: neighborhoods(data.clusters.fine, xs, ys, points.map(p => p.clusterFine), core, hues),
    bounds: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
  };
}

/** soft light where tracks gather, small enough to hand over as one picture */
export const atlasFog = (atlas: PreparedAtlas, dark: boolean): Fog => fog(atlas.xs, atlas.ys, dark, 128);

/** One frame of the map, in screen pixels. It reaches `overscan` of a screen past each edge so a pan has something to reveal. */
export interface Rect { x: number; y: number; w: number; h: number }
export interface Frame { width: number; height: number; view: AtlasView; overscan: number; selected: number; keepOut?: Rect[] }

export interface Label { key: string; text: string; x: number; y: number; size: number; weight: '500' | '600' | '700'; alpha: number; /** a place name's hue */ hue?: number }
/** a drawn node: half its width, and the point or person it is */
export interface Node { i: number; x: number; y: number; half: number }
export interface Scene {
  frame: Frame;
  scale: number;
  cx: number;
  cy: number;
  fogAlpha: number;
  /** quiet tracks as specks: one path per hue and size, stroked `width` wide with round caps */
  beads: { key: string; hue: number; width: number; d: string; shine: string }[];
  /** tracks with a cover to show, and those without one, which are drawn as a tile with a note */
  covers: Node[];
  blanks: { hue: number; tiles: string; notes: string }[];
  faces: Node[];
  labels: Label[];
  names: { x: number; y: number; hw: number; hh: number; place: Neighborhood }[];
  /** every drawn node's half-width: tracks, then people */
  half: Float32Array;
  selection?: Node & { links: string };
}

const fixed = (v: number) => Math.round(v * 10) / 10;
/** a dot as a near-zero stroke: drawn with a round cap as wide as the dot */
const dot = (x: number, y: number) => `M${fixed(x)} ${fixed(y)}h.01`;
/** above this half-width a track is its cover, below it a speck */
const COVER = (NODE.bead + NODE.tile) / 2;

function tilePath(x: number, y: number, h: number): string {
  const r = fixed(h * 0.4);
  const side = fixed(h * 2 - r * 2);
  return `M${fixed(x - h + r)} ${fixed(y - h)}h${side}a${r} ${r} 0 0 1 ${r} ${r}v${side}a${r} ${r} 0 0 1 ${-r} ${r}h${-side}a${r} ${r} 0 0 1 ${-r} ${-r}v${-side}a${r} ${r} 0 0 1 ${r} ${-r}z`;
}

/** the note the web draws on a track without art */
function notePath(x: number, y: number, h: number): string {
  const at = (u: number, v: number) => `${fixed(x + (u / 64 - 1) * h)} ${fixed(y + (v / 64 - 1) * h)}`;
  const r = fixed(h / 8);
  const head = (u: number, v: number) => `M${at(u - 8, v)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
  return `M${at(51, 82)}L${at(51, 44)}L${at(87, 37)}L${at(87, 76)}L${at(81, 76)}L${at(81, 44)}L${at(57, 49)}L${at(57, 82)}z${head(46, 82)}${head(76, 76)}`;
}

/** rough rendered width, for keeping labels apart; the app has no text measuring off screen */
const textWidth = (text: string, size: number) => text.length * size * 0.56;
const fitText = (text: string, room: number, size: number) => {
  const most = Math.max(3, Math.floor(room / (size * 0.56)));
  return text.length > most ? text.slice(0, most - 1).trimEnd() + '…' : text;
};

export function project(frame: Pick<Frame, 'width' | 'height' | 'view'>) {
  const scale = viewScale(frame.view, frame.width, frame.height);
  const cx = frame.width / 2 + frame.view.panX * scale;
  const cy = frame.height / 2 + frame.view.panY * scale;
  return {
    scale, cx, cy,
    toScreen: (x: number, y: number): [number, number] => [cx + x * scale, cy + y * scale],
    toData: (sx: number, sy: number): [number, number] => [(sx - cx) / scale, (sy - cy) / scale]
  };
}

export type Hit = { artist: AtlasArtist } | { point: number } | { place: Neighborhood } | { near: number };

/** what a tap at (sx, sy) lands on: a cover or face, a place's name, or the closest speck, which is somewhere to go rather than something to pick */
export function hitTest(atlas: PreparedAtlas, scene: Scene, sx: number, sy: number): Hit | null {
  const { field } = atlas;
  let best = -1;
  let score = 14;
  for (let i = 0; i < scene.half.length; i++) {
    const h = scene.half[i];
    if (h <= 0) continue;
    const d = Math.max(Math.abs(scene.cx + field.x[i] * scene.scale - sx), Math.abs(scene.cy + field.y[i] * scene.scale - sy)) - h;
    if (d < score) { score = d; best = i; }
  }
  const readable = best >= 0 && scene.half[best] >= TOO_SMALL;
  const name = scene.names.find(n => Math.abs(n.x - sx) < n.hw + 6 && Math.abs(n.y - sy) < n.hh + 10);
  if (name && !(readable && score < 0)) return { place: name.place };
  if (best < 0) return null;
  if (best >= atlas.data.points.length) return { artist: atlas.people[best - atlas.data.points.length] };
  return readable ? { point: best } : { near: best };
}

export function buildScene(atlas: PreparedAtlas, frame: Frame): Scene {
  const { width: W, height: H } = frame;
  const { scale, cx, cy } = project(frame);
  const ox = W * frame.overscan;
  const oy = H * frame.overscan;
  const { field, hues, data } = atlas;
  const tracks = data.points.length;
  const half = nodeSizes(field, scale, new Float32Array(field.x.length));

  const beads = new Map<string, { hue: number; width: number; d: string[]; shine: string[] }>();
  const blanks = new Map<number, { tiles: string[]; notes: string[] }>();
  const covers: Node[] = [];
  const faces: Node[] = [];
  /** what words keep off: everything drawn bigger than a speck */
  const solid: Node[] = [];
  let selection: Scene['selection'];
  for (const i of field.order) {
    let h = half[i];
    const x = cx + field.x[i] * scale;
    const y = cy + field.y[i] * scale;
    if (i === frame.selected) {
      // the picked track stands up out of the map, however small it was
      h += Math.max(Math.min(6, h * 0.16), 11 - h);
      const links = nearest(atlas.xs, atlas.ys, i, 5).map(j => `M${fixed(x)} ${fixed(y)}L${fixed(cx + field.x[j] * scale)} ${fixed(cy + field.y[j] * scale)}`).join('');
      selection = { i, x, y, half: h, links };
      solid.push(selection);
      continue;
    }
    if (h <= 0 || x + h < -ox || x - h > W + ox || y + h < -oy || y - h > H + oy) continue;
    if (i >= tracks || h >= COVER) solid.push({ i, x, y, half: h });
    if (i >= tracks) faces.push({ i: i - tracks, x, y, half: h });
    else if (h < COVER) {
      // two hues share a path, and sizes round to half a pixel, so a whole map is a few dozen paths
      const hue = hues[i] - (hues[i] % 2);
      const width = Math.round(h * 4) / 2;
      const key = `${hue}:${width}`;
      let bead = beads.get(key);
      if (!bead) beads.set(key, (bead = { hue, width, d: [], shine: [] }));
      bead.d.push(dot(x, y));
      if (h > 1.5) bead.shine.push(dot(x - h * 0.22, y - h * 0.28));
    } else if (data.points[i].thumb) covers.push({ i, x, y, half: h });
    else {
      let blank = blanks.get(hues[i]);
      if (!blank) blanks.set(hues[i], (blank = { tiles: [], notes: [] }));
      blank.tiles.push(tilePath(x, y, h));
      blank.notes.push(notePath(x, y, h));
    }
  }
  const { labels, names } = placeLabels(atlas, frame, { scale, cx, cy }, half, solid);
  return {
    frame, scale, cx, cy, half, covers, faces, selection, labels, names,
    fogAlpha: 1 - 0.7 * clamp01((scale - 800) / 2600),
    beads: [...beads].map(([key, b]) => ({ key, hue: b.hue, width: b.width, d: b.d.join(''), shine: b.shine.join('') })),
    blanks: [...blanks].map(([hue, b]) => ({ hue, tiles: b.tiles.join(''), notes: b.notes.join('') }))
  };
}

/** one pass over every word on the map, biggest places first, so nothing lands on anything else */
function placeLabels(atlas: PreparedAtlas, frame: Frame, { scale, cx, cy }: { scale: number; cx: number; cy: number }, half: Float32Array, drawn: Node[]): Pick<Scene, 'labels' | 'names'> {
  const { width: W, height: H } = frame;
  const { field, data } = atlas;
  type Box = { x: number; y: number; hw: number; hh: number };
  const taken: Box[] = (frame.keepOut ?? []).map(r => ({ x: r.x + r.w / 2, y: r.y + r.h / 2, hw: r.w / 2, hh: r.h / 2 }));
  const solid: Box[] = drawn.filter(n => n.half > 8).map(n => ({ x: n.x, y: n.y, hw: n.half, hh: n.half }));
  const free = (box: Box, over: Box[]) => !over.some(o => Math.abs(o.x - box.x) < o.hw + box.hw && Math.abs(o.y - box.y) < o.hh + box.hh);
  const labels: Label[] = [];
  const names: Scene['names'] = [];
  const place = (list: Neighborhood[], alpha: number, sizes: [number, number]) => {
    if (alpha < 0.02) return;
    const seen = new Set<string>();
    for (const n of list) {
      if (seen.size >= 6) break;
      if (seen.has(n.label)) continue;
      const size = Math.round((sizes[0] + (sizes[1] - sizes[0]) * Math.sqrt(n.count / list[0].count)) * 2) / 2;
      const hw = textWidth(n.label, size) / 2 + 6;
      const hh = size / 2 + 4;
      const x = cx + n.x * scale;
      if (x - hw < 8 || x + hw > W - 8) continue;
      for (const y of [cy + n.top * scale - size, cy + n.bottom * scale + size, cy + n.y * scale]) {
        const box = { x, y, hw, hh };
        if (y < hh + 6 || y > H - hh - 40 || !free(box, taken) || !free({ ...box, hw: hw - 6, hh: hh - 4 }, solid)) continue;
        taken.push(box);
        names.push({ ...box, place: n });
        labels.push({ key: `p${n.id}:${list === atlas.regions}`, text: n.label, x, y, size, weight: '700', alpha, hue: n.step });
        seen.add(n.label);
        break;
      }
    }
  };
  place(atlas.regions, fadeOut(scale, NAMES.regionsOut[0], NAMES.regionsOut[1]), [12, 15]);
  place(atlas.groups, fadeIn(scale, NAMES.groupsIn[0], NAMES.groupsIn[1]) * fadeOut(scale, NAMES.groupsOut[0], NAMES.groupsOut[1]), [11.5, 13]);

  if (scale > 1000) for (const i of field.order) {
    const h = half[i];
    if (i >= data.points.length || h < 18) continue;
    const x = cx + field.x[i] * scale;
    const y = cy + field.y[i] * scale;
    if (x < 0 || x > W || y < 0 || y > H) continue;
    const both = h > 34;
    const room = 2 * h + 14;
    const box = { x, y: y + h + (both ? 17 : 10), hw: room / 2 - 2, hh: both ? 14 : 7 };
    if (!free(box, taken) || !free({ ...box, hh: box.hh - 3 }, solid.filter(o => o.y > y + 1))) continue;
    taken.push(box);
    const alpha = clamp01((h - 18) / 5);
    labels.push({ key: `t${i}`, text: fitText(data.points[i].title, room, 10.5), x, y: y + h + 10, size: 10.5, weight: '600', alpha });
    if (both) labels.push({ key: `a${i}`, text: fitText(data.points[i].artist, room, 10), x, y: y + h + 23, size: 10, weight: '500', alpha: alpha * 0.62 });
  }
  return { labels, names };
}

