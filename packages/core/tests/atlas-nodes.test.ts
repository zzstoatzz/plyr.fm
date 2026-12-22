import assert from 'node:assert/strict';
import test from 'node:test';
import { flight } from '../src/atlas/flight.ts';
import { GAP, nodeField, nodeSizes, spread, weights } from '../src/atlas/nodes.ts';

/** a crowded map: tight clumps, some tracks on the very same spot */
function crowd(n = 600) {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const xs = Array.from({ length: n }, (_, i) => (i % 5) * 0.4 + random() * 0.3);
  const ys = Array.from({ length: n }, (_, i) => (i % 3) * 0.4 + random() * 0.3);
  for (let i = 0; i < 12; i++) { xs[i] = 0.1; ys[i] = 0.1; }
  const loud = weights(xs.map((_, i) => ({ plays: (i * 37) % 500, likes: i % 9 })));
  return { ...spread(xs, ys), loud };
}

test('tracks that sound the same are parted, so zooming in always separates them', () => {
  const { x, y } = crowd();
  let closest = Infinity;
  for (let i = 0; i < x.length; i++) for (let j = 0; j < i; j++) closest = Math.min(closest, Math.hypot(x[i] - x[j], y[i] - y[j]));
  assert.ok(closest > GAP * 0.8, `closest pair ${closest}`);
});

test('covers never overlap, and every track has one once zoomed in', () => {
  const { x, y, loud } = crowd();
  const field = nodeField(Array.from(x, (_, i) => ({ x: x[i], y: y[i], weight: loud[i], round: false })));
  for (const scale of [160, 500, 1000, 2500, 8000]) {
    const half = nodeSizes(field, scale, new Float32Array(x.length));
    for (let i = 0; i < x.length; i++) for (let j = 0; j < i; j++) {
      if (!half[i] || !half[j]) continue;
      const apart = Math.max(Math.abs(x[i] - x[j]), Math.abs(y[i] - y[j])) * scale;
      // specks far out may touch by less than a pixel
      assert.ok(apart > half[i] + half[j] - 1, `${i} and ${j} overlap at ${scale}`);
    }
    if (scale === 8000) assert.ok(half.every(h => h > 20));
  }
});

test('a flight starts and ends where it was asked to, and pulls back on a long trip', () => {
  const from = { zoom: 8, panX: -1, panY: 0 };
  const to = { zoom: 8, panX: 1, panY: 0.2 };
  const path = flight(from, to);
  for (const [t, end] of [[0, from], [1, to]] as const) for (const key of ['zoom', 'panX', 'panY'] as const) assert.ok(Math.abs(path.at(t)[key] - end[key]) < 1e-6);
  assert.ok(path.at(0.5).zoom < 8);
});
