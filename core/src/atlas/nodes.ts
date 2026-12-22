/** Where each track sits and how big it is drawn, shared by every client. */

/** the closest two tracks may sit, in map units: near-identical sounds would otherwise share one spot at any zoom */
export const GAP = 0.02;
const NEAR = 40;

/** Nudges tracks apart until none is closer than `gap`, moving each as little as it can. */
export function spread(xs: ArrayLike<number>, ys: ArrayLike<number>, gap = GAP, rounds = 60): { x: Float32Array; y: Float32Array } {
  const n = xs.length;
  const x = Float32Array.from(xs);
  const y = Float32Array.from(ys);
  let pairs: number[] = [];
  for (let round = 0; round < rounds; round++) {
    // tracks move a little each round, so who's close enough to matter only needs a look now and then
    if (round % 8 === 0) {
      pairs = [];
      const grid = cells(x, y, gap);
      for (let i = 0; i < n; i++) eachNear(grid, x[i], y[i], gap, j => { if (j > i) pairs.push(i, j); });
    }
    let moved = false;
    for (let k = 0; k < pairs.length; k += 2) {
      const i = pairs[k];
      const j = pairs[k + 1];
      let dx = x[j] - x[i];
      let dy = y[j] - y[i];
      const d2 = dx * dx + dy * dy;
      if (d2 >= gap * gap) continue;
      let push: number;
      if (d2 < 1e-12) {
        // the same spot: part them in a direction that depends only on which tracks they are
        const angle = (i * 2.399963 + j) % (Math.PI * 2);
        dx = Math.cos(angle);
        dy = Math.sin(angle);
        push = gap / 2;
      } else {
        const d = Math.sqrt(d2);
        push = (gap - d) / 2 / d;
      }
      x[i] -= dx * push;
      y[i] -= dy * push;
      x[j] += dx * push;
      y[j] += dy * push;
      moved = true;
    }
    if (!moved) break;
  }
  return { x, y };
}

function cells(x: ArrayLike<number>, y: ArrayLike<number>, size: number): { size: number; at: Map<number, number[]> } {
  const at = new Map<number, number[]>();
  for (let i = 0; i < x.length; i++) {
    const key = cellKey(Math.floor(x[i] / size), Math.floor(y[i] / size));
    const cell = at.get(key);
    if (cell) cell.push(i);
    else at.set(key, [i]);
  }
  return { size, at };
}
const cellKey = (gx: number, gy: number) => (gx + 5000) * 10007 + gy + 5000;

function eachNear(grid: ReturnType<typeof cells>, x: number, y: number, reach: number, visit: (j: number) => void): void {
  const gx = Math.floor(x / grid.size);
  const gy = Math.floor(y / grid.size);
  const span = Math.ceil(reach / grid.size);
  for (let a = gx - span; a <= gx + span; a++) {
    for (let b = gy - span; b <= gy + span; b++) for (const j of grid.at.get(cellKey(a, b)) ?? []) visit(j);
  }
}

/** a node on the map: a track's cover, or an artist's face */
export interface NodeSpec { x: number; y: number; /** 0..1, how much it stands out from far away */ weight: number; round: boolean }

/** Nodes in the order they claim room, each with the bigger neighbours it has to fit beside. */
export interface NodeField { x: Float32Array; y: Float32Array; weight: Float32Array; round: Uint8Array; order: Int32Array; near: Int32Array }

export function nodeField(nodes: NodeSpec[]): NodeField {
  const n = nodes.length;
  const x = Float32Array.from(nodes, p => p.x);
  const y = Float32Array.from(nodes, p => p.y);
  const weight = Float32Array.from(nodes, p => p.weight);
  const round = Uint8Array.from(nodes, p => (p.round ? 1 : 0));
  const order = Int32Array.from(nodes.map((_, i) => i).sort((a, b) => round[b] - round[a] || weight[b] - weight[a] || a - b));
  const rank = new Int32Array(n);
  order.forEach((i, k) => { rank[i] = k; });
  const near = new Int32Array(n * NEAR).fill(-1);
  // two of the loudest still meet from this far apart on the smallest map a phone opens to
  const reach = GAP * 8;
  const grid = cells(x, y, GAP);
  for (let i = 0; i < n; i++) {
    const found: { j: number; d: number }[] = [];
    eachNear(grid, x[i], y[i], reach, j => {
      if (rank[j] < rank[i]) found.push({ j, d: Math.max(Math.abs(x[j] - x[i]), Math.abs(y[j] - y[i])) - weight[j] * GAP * 3 });
    });
    found.sort((a, b) => a.d - b.d).slice(0, NEAR).forEach((f, k) => { near[i * NEAR + k] = f.j; });
  }
  return { x, y, weight, round, order, near };
}

/** px per map unit where a typical desktop opens; sizes are tuned here and follow the zoom from it */
const REFERENCE = 500;
export const NODE = { quiet: 2.7, loud: 19, maxTile: 60, face: [7, 19], maxFace: 28, gap: 1.5, bead: 3.9, tile: 5.2 };

/** drawn smaller than this, a tap means "take me there" rather than "this track" */
export const TOO_SMALL = 7;
/** px per map unit where names hand over: regions, then the smaller groups inside them, then tracks */
export const NAMES = { regionsOut: [1000, 500], groupsIn: [900, 500], groupsOut: [3600, 1600] };

/** how big a node wants to be, as half its width in px. quiet tracks catch up with loud ones on the way in */
export function wantedHalf(weight: number, round: boolean, scale: number): number {
  const r = scale / REFERENCE;
  if (round) return Math.min(NODE.maxFace, (NODE.face[0] + (NODE.face[1] - NODE.face[0]) * weight) * Math.pow(r, r < 1 ? 0.5 : 0.22));
  const quiet = NODE.quiet * Math.pow(r, r < 1 ? 0.6 : 1.2);
  const loud = NODE.loud * Math.pow(r, r < 1 ? 0.42 : 0.6);
  return Math.min(NODE.maxTile, quiet + Math.max(0, loud - quiet) * weight);
}

/**
 * Half-widths in px for this scale. Louder nodes claim room first and the rest shrink to fit beside them,
 * so nothing overlaps at any zoom and every size changes smoothly. 0 means it's tucked behind a bigger one.
 */
export function nodeSizes(field: NodeField, scale: number, out: Float32Array): Float32Array {
  const { x, y, weight, round, order, near } = field;
  for (const i of order) {
    let half = wantedHalf(weight[i], round[i] === 1, scale);
    for (let k = i * NEAR; k < (i + 1) * NEAR; k++) {
      const j = near[k];
      if (j < 0) break;
      const taken = out[j];
      if (taken <= 0) continue;
      const dx = Math.abs(x[j] - x[i]) * scale;
      const dy = Math.abs(y[j] - y[i]) * scale;
      const apart = round[i] || round[j] ? Math.hypot(dx, dy) * (round[i] && round[j] ? 1 : 0.92) : Math.max(dx, dy);
      half = Math.min(half, apart - taken - (taken > NODE.bead ? NODE.gap : 0));
      if (half < 0.9) { half = apart > taken + 0.5 && taken <= NODE.bead ? 0.9 : Math.max(0, half); }
      if (half <= 0) break;
    }
    out[i] = half < 0.55 ? 0 : half;
  }
  return out;
}

/** 0..1: how loud a track is on the map, from its plays and likes against the whole catalog */
export function weights(points: { plays: number; likes: number }[]): Float32Array {
  const raw = points.map(p => Math.log1p(p.plays + 4 * p.likes));
  const top = Math.max(1, ...raw);
  return Float32Array.from(raw, v => Math.pow(v / top, 1.8));
}

/** the few tracks number `i` sits closest to: what it sounds most like */
export function nearest(xs: ArrayLike<number>, ys: ArrayLike<number>, i: number, count: number): number[] {
  const apart = (j: number) => (xs[j] - xs[i]) ** 2 + (ys[j] - ys[i]) ** 2;
  const found: number[] = [];
  for (let j = 0; j < xs.length; j++) {
    if (j === i || (found.length === count && apart(j) >= apart(found[count - 1]))) continue;
    found.push(j);
    found.sort((a, b) => apart(a) - apart(b));
    found.length = Math.min(found.length, count);
  }
  return found;
}
