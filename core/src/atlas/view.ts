import type { AtlasArtist } from './types.ts';

/** where the map is looking: `zoom` over a base of 42% of the short side, centred on (-panX, -panY) */
export interface AtlasView { zoom: number; panX: number; panY: number }

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 120;

export const clampZoom = (zoom: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));

/** pixels per data unit */
export function viewScale(view: AtlasView, width: number, height: number): number {
  return Math.min(width, height) * 0.42 * view.zoom;
}

export interface ScreenRect { x: number; y: number; w: number; h: number }

export interface FitOptions {
  /** pixels covered along the whole top and bottom edges */
  top?: number;
  bottom?: number;
  /** overlays no track may sit under; the map can still run beside them */
  keepOut?: ScreenRect[];
  /** every track, far-off islands included */
  whole?: boolean;
}

/** clumps further apart than this share of the map are separate */
const ISLAND_GAP = 0.1;
/** a separate clump this size is part of the catalog's body, however far off it sits */
const BODY_SHARE = 0.1;

/**
 * The tracks in the main body of the map. How far a small clump lands from the rest says little
 * (UMAP keeps neighbours, not distances), so one shouldn't decide how big everything else is drawn.
 */
export function mainBody(xs: ArrayLike<number>, ys: ArrayLike<number>): number[] {
  const all = Array.from(xs, (_, i) => i);
  const [x0, x1, y0, y1] = boundsOf(xs, ys, all);
  const size = Math.max(x1 - x0, y1 - y0) * ISLAND_GAP;
  if (!(size > 0)) return all;
  const cells = new Map<string, number[]>();
  for (const i of all) {
    const key = `${Math.floor((xs[i] - x0) / size)},${Math.floor((ys[i] - y0) / size)}`;
    const cell = cells.get(key);
    if (cell) cell.push(i);
    else cells.set(key, [i]);
  }
  // cells that touch belong to one clump
  const clumps: number[][] = [];
  for (const start of [...cells.keys()]) {
    if (!cells.has(start)) continue;
    const clump: number[] = [];
    const queue = [start];
    while (queue.length) {
      const key = queue.pop()!;
      const cell = cells.get(key);
      if (!cell) continue;
      cells.delete(key);
      for (const i of cell) clump.push(i);
      const [gx, gy] = key.split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) queue.push(`${gx + dx},${gy + dy}`);
    }
    clumps.push(clump);
  }
  const largest = Math.max(...clumps.map(c => c.length));
  return clumps.filter(c => c.length === largest || c.length >= all.length * BODY_SHARE).flat();
}

function boundsOf(xs: ArrayLike<number>, ys: ArrayLike<number>, ids: number[]): [number, number, number, number] {
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const i of ids) {
    x0 = Math.min(x0, xs[i]);
    x1 = Math.max(x1, xs[i]);
    y0 = Math.min(y0, ys[i]);
    y1 = Math.max(y1, ys[i]);
  }
  return [x0, x1, y0, y1];
}

/** where the map may slide within its spare room, nearest the middle first */
const SLIDES = [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1]
  .flatMap((x, _, all) => all.map(y => [x, y]))
  .sort((a, b) => Math.hypot(...a) - Math.hypot(...b));

/** how much size the map gives up to sit nearer the middle, per screen it would otherwise sit off by */
const OFF_CENTRE = 1.2;
/** far-off islands come along when that costs the rest of the map less size than this */
const ISLAND_COST = 0.15;

/** The opening view: the main body of the map, large and near the middle, clear of the overlays. */
export function fitView(xs: ArrayLike<number>, ys: ArrayLike<number>, width: number, height: number, options: FitOptions = {}): AtlasView {
  const all = Array.from(xs, (_, i) => i);
  const everything = frame(xs, ys, all, width, height, options);
  if (options.whole) return everything;
  const body = mainBody(xs, ys);
  if (body.length === all.length) return everything;
  const main = frame(xs, ys, body, width, height, options);
  return everything.zoom >= main.zoom * (1 - ISLAND_COST) ? everything : main;
}

function frame(xs: ArrayLike<number>, ys: ArrayLike<number>, ids: number[], width: number, height: number, { top = 0, bottom = 0, keepOut = [] }: FitOptions): AtlasView {
  const [x0, x1, y0, y1] = boundsOf(xs, ys, ids);
  const spanX = Math.max(0.01, x1 - x0);
  const spanY = Math.max(0.01, y1 - y0);
  const base = Math.min(width, height) * 0.42;
  const [t, b] = [top, bottom].map(px => Math.min(px, height / 3));
  const roomX = 0.9 * width;
  const roomY = 0.86 * (height - t - b);
  const largest = Math.max(MIN_ZOOM, Math.min(4, Math.min(roomX / (spanX * base), roomY / (spanY * base))));
  const at = (zoom: number, slideX = 0, slideY = 0): AtlasView => {
    const scale = base * zoom;
    const x = slideX * Math.max(0, roomX - spanX * scale) / 2;
    const y = slideY * Math.max(0, roomY - spanY * scale) / 2 + (t - b) / 2;
    return { zoom, panX: x / scale - (x0 + x1) / 2, panY: y / scale - (y0 + y1) / 2 };
  };
  const clear = (view: AtlasView) => {
    const scale = base * view.zoom;
    return !ids.some(i => {
      const x = width / 2 + (xs[i] + view.panX) * scale;
      const y = height / 2 + (ys[i] + view.panY) * scale;
      return keepOut.some(r => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    });
  };
  let best: AtlasView | undefined;
  let bestScore = 0;
  for (let zoom = largest; zoom >= Math.max(MIN_ZOOM, largest / 3) && zoom > bestScore; zoom *= 0.97) {
    for (const [slideX, slideY] of SLIDES) {
      const spareX = Math.max(0, roomX - spanX * base * zoom) / width;
      const spareY = Math.max(0, roomY - spanY * base * zoom) / height;
      const score = zoom * (1 - OFF_CENTRE * Math.hypot(slideX * spareX, slideY * spareY) / 2);
      if (score <= bestScore) continue;
      const view = at(zoom, slideX, slideY);
      if (clear(view)) [best, bestScore] = [view, score];
    }
  }
  return best ?? at(largest);
}

/**
 * An artist's face, in pixels: visible from the whole-map view and growing with sqrt(zoom), so walking in
 * makes an artist more present without ballooning past the tracks. The zoom-scaled cap keeps a dominant
 * catalog from owning the overview.
 */
export function artistRadius(artist: Pick<AtlasArtist, 'count'>, zoom: number): number {
  return Math.min(12 + zoom * 5, 34, (3.5 + Math.sqrt(artist.count) * 1.2) * Math.sqrt(zoom));
}

/** how much a track stands out, for which titles get a label first */
export function popularity(point: { plays: number; likes: number }): number {
  return Math.log(1 + point.plays) + 2 * Math.log(1 + point.likes);
}

/** a bucketed index of points, for finding the one under a finger */
export class PointGrid {
  private cells = new Map<string, number[]>();
  private readonly xs: ArrayLike<number>;
  private readonly ys: ArrayLike<number>;
  private readonly size: number;

  constructor(xs: ArrayLike<number>, ys: ArrayLike<number>, size = 0.02) {
    this.xs = xs;
    this.ys = ys;
    this.size = size;
    for (let i = 0; i < xs.length; i++) {
      const key = `${Math.floor(xs[i] / size)},${Math.floor(ys[i] / size)}`;
      let cell = this.cells.get(key);
      if (!cell) this.cells.set(key, (cell = []));
      cell.push(i);
    }
  }

  /** the closest point to (x, y) within `r` data units, or -1 */
  nearest(x: number, y: number, r: number): number {
    const cs = this.size;
    let best = -1;
    let bestD = r * r;
    for (let gx = Math.floor((x - r) / cs); gx <= Math.floor((x + r) / cs); gx++) {
      for (let gy = Math.floor((y - r) / cs); gy <= Math.floor((y + r) / cs); gy++) {
        for (const i of this.cells.get(`${gx},${gy}`) ?? []) {
          const dx = this.xs[i] - x;
          const dy = this.ys[i] - y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD) {
            bestD = d2;
            best = i;
          }
        }
      }
    }
    return best;
  }
}
