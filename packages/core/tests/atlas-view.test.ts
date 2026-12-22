import assert from 'node:assert/strict';
import test from 'node:test';
import { fitView, mainBody, viewScale, type FitOptions } from '../src/atlas/view.ts';

/** `n` tracks filling a w × h box around (x, y) */
const clump = (n: number, x: number, y: number, w: number, h: number) =>
  Array.from({ length: n }, (_, i) => [x + w * ((i * 0.618) % 1 - 0.5), y + h * ((i * 0.382 + i / n) % 1 - 0.5)]);

// shaped like the live map: a broad body, a big neighbour close by, and a small island far off
const body = clump(1080, -0.15, -0.32, 1.1, 1.35);
const neighbour = clump(180, 0.78, -0.05, 0.45, 0.36);
const island = clump(70, -0.93, 0.86, 0.13, 0.28);
const split = (points: number[][]) => [points.map(p => p[0]), points.map(p => p[1])] as const;
const [xs, ys] = split([...body, ...neighbour, ...island]);
const inBody = body.length + neighbour.length;

function placed(width: number, height: number, options: FitOptions = {}) {
  const view = fitView(xs, ys, width, height, options);
  const scale = viewScale(view, width, height);
  return { view, at: xs.map((x, i) => [width / 2 + (x + view.panX) * scale, height / 2 + (ys[i] + view.panY) * scale]) };
}

test('a small far-off island is not part of the main body; a big neighbour is', () => {
  assert.deepEqual(mainBody(xs, ys).sort((a, b) => a - b), Array.from({ length: inBody }, (_, i) => i));
});

test('where an island lands does not change how large the map opens', () => {
  const [nx, ny] = split([...body, ...neighbour, ...island.map(([x, y]) => [x, y - 0.06])]);
  assert.equal(fitView(nx, ny, 1280, 800).zoom, placed(1280, 800).view.zoom);
});

test('a far-off clump holding much of the catalog still opens in view', () => {
  const [fx, fy] = split([...clump(100, -0.8, -0.8, 0.3, 0.3), ...clump(80, 0.8, 0.8, 0.3, 0.3)]);
  assert.equal(mainBody(fx, fy).length, 180);
});

test('the opening view fills a desktop and keeps tracks out from under the title and controls', () => {
  for (const [width, height] of [[684, 800], [1064, 740], [1278, 860], [1704, 1000], [2344, 1300]]) {
    const keepOut = [{ x: 0, y: 0, w: 536, h: 170 }, { x: width - 212, y: height - 121, w: 212, h: 121 }];
    const { at } = placed(width, height, { keepOut });
    const main = at.slice(0, inBody);
    for (const [x, y] of main) {
      assert.ok(x >= 0 && x <= width && y >= 0 && y <= height);
      assert.ok(!keepOut.some(r => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h));
    }
    const span = (axis: number) => Math.max(...main.map(p => p[axis])) - Math.min(...main.map(p => p[axis]));
    assert.ok(Math.max(span(0) / width, span(1) / height) > 0.65, `${width}x${height}`);
  }
});

test('the whole map brings every track into view', () => {
  for (const [width, height] of [[390, 700], [1280, 800]]) {
    const { at } = placed(width, height, { top: 90, bottom: 64, whole: true });
    for (const [x, y] of at) assert.ok(x >= 0 && x <= width && y >= 90 && y <= height - 64);
  }
});
