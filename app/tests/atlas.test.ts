import assert from 'node:assert/strict';
import test from 'node:test';
import type { AtlasData } from '@plyr/next-core/atlas/types';
import { fitView, MAX_ZOOM, viewScale } from '@plyr/next-core/atlas/view';
import { between, keepOnMap, panBy, pinchBy, strayed } from '../src/atlas/camera.ts';
import { buildScene, halfAt, hitTest, prepareAtlas, project, type Label, type Scene } from '../src/atlas/scene.ts';

function fixture(): AtlasData {
  const points = Array.from({ length: 400 }, (_, i) => {
    const cluster = i % 4;
    const angle = i * 2.399;
    const spread = 0.05 + (i % 7) * 0.01;
    return {
      x: [-0.5, 0.5, -0.5, 0.5][cluster] + Math.cos(angle) * spread, y: [-0.5, -0.5, 0.5, 0.5][cluster] + Math.sin(angle) * spread,
      id: i + 1, title: `track ${i}`, artist: `artist ${cluster}`, handle: `a${cluster}.test`, thumb: `https://images.test/${i}.webp`,
      plays: i, likes: i % 5, clusterCoarse: cluster, clusterFine: cluster * 2 + (i % 2), core: true
    };
  });
  const coarse = [0, 1, 2, 3].map(id => ({ id, label: `region ${id}`, cx: 0, cy: 0, count: 100 }));
  const fine = Array.from({ length: 8 }, (_, id) => ({ id, label: `cluster ${id}`, cx: 0, cy: 0, count: 50, parent: id >> 1 }));
  const artists = [0, 1, 2, 3].map(i => ({ did: `did:plc:${i}`, handle: `a${i}.test`, name: `artist ${i}`, avatar: '', cx: points[i].x, cy: points[i].y, count: 100 }));
  return { points, clusters: { coarse, fine }, artists, meta: { generatedAt: '2026-11-23T00:00:00Z', nTracks: points.length } };
}

const atlas = prepareAtlas(fixture());
const size = { width: 390, height: 700 };

const { width, height } = size;
const view = fitView(atlas.xs, atlas.ys, width, height);

test('a pinch keeps the point under the fingers in place', () => {
  const before = project({ ...size, view });
  const spot = before.toData(120, 300);
  const pinched = panBy(pinchBy(pinchBy(view, 1.3, 120, 300, width, height), 1.2, 120, 300, width, height), 15, -10, width, height);
  const [sx, sy] = project({ ...size, view: pinched }).toScreen(...spot);
  assert.ok(Math.abs(sx - 135) < 1e-6 && Math.abs(sy - 290) < 1e-6);
  assert.ok(Math.abs(viewScale(pinched, width, height) / before.scale - 1.56) < 1e-9);
});

test('an eased zoom holds its focal point at every step', () => {
  const to = pinchBy(view, 2, 100, 200, width, height);
  const spot = project({ ...size, view }).toData(100, 200);
  for (const t of [0.1, 0.5, 0.9, 1]) {
    const [sx, sy] = project({ ...size, view: between(view, to, t) }).toScreen(...spot);
    assert.ok(Math.abs(sx - 100) < 1e-6 && Math.abs(sy - 200) < 1e-6);
  }
});

test('the map is laid out again before a pan or pinch shows past it', () => {
  assert.equal(strayed(view, panBy(view, 40, 0, width, height), width, height, 0.25), false);
  assert.equal(strayed(view, panBy(view, 100, 0, width, height), width, height, 0.25), true);
  assert.equal(strayed(view, pinchBy(view, 0.7, 195, 350, width, height), width, height, 0.25), true);
});

test('zoom stays within the map limits', () => {
  assert.equal(pinchBy(view, 1000, 0, 0, width, height).zoom, MAX_ZOOM);
});

test('covers never overlap by a pixel at any zoom, not even between the stops their sizes are worked out at', () => {
  const tracks = atlas.data.points.length;
  for (let scale = 90; scale < viewScale({ ...view, zoom: MAX_ZOOM }, width, height); scale *= 1.13) {
    const half = Array.from({ length: tracks }, (_, i) => halfAt(atlas.sizes, i, scale) * scale);
    for (let i = 0; i < tracks; i++) for (let j = i + 1; j < tracks; j++) {
      if (half[i] < 4 || half[j] < 4) continue;
      const apart = Math.max(Math.abs(atlas.xs[i] - atlas.xs[j]), Math.abs(atlas.ys[i] - atlas.ys[j])) * scale;
      assert.ok(apart > half[i] + half[j] - 1, `${i} and ${j} overlap at ${scale}`);
    }
  }
});

/** where a label's middle is on screen */
const spotOf = (scene: Scene, l: Label) => ({ x: scene.cx + l.x * scene.scale, y: scene.cy + l.y * scene.scale + (l.under === undefined ? 0 : scene.half[l.under]) + l.dy });
const frame = (view: { zoom: number; panX: number; panY: number }, selected = -1) => ({ ...size, view, overscan: 0.2, selected });

test('every track is drawn once, as a cover, a tile or a speck, and words never land on each other', () => {
  for (const zoom of [view.zoom, 3, 8, 20]) {
    const scene = buildScene(atlas, frame({ ...view, zoom }));
    if (zoom === view.zoom) {
      const specks = scene.beads.reduce((n, b) => n + b.d.split('M').length - 1, 0);
      assert.equal(specks + scene.tiles.length + scene.faces.length, scene.half.filter(h => h > 0).length);
      assert.equal(scene.faces.length, 4, 'every artist shows a face from the opening view');
      assert.ok(scene.names.length > 0, 'places are named from the opening view');
    }
    const boxes = scene.labels.map(l => ({ ...spotOf(scene, l), hw: l.text.length * l.size * 0.28, hh: l.size / 2 }));
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= a.hw + b.hw || Math.abs(a.y - b.y) >= a.hh + b.hh, `labels overlap at zoom ${zoom}`);
    }
  }
});

test('a tap picks a cover, opens a face, goes to a speck or a named place, and ignores empty map', () => {
  const near = { zoom: 12, panX: -atlas.xs[399], panY: -atlas.ys[399] };
  const close = buildScene(atlas, frame(near));
  assert.deepEqual(hitTest(atlas, close, size.width / 2, size.height / 2), { point: 399 });

  const open = buildScene(atlas, frame(fitView(atlas.xs, atlas.ys, size.width, size.height)));
  const [face] = open.faces;
  assert.deepEqual(hitTest(atlas, open, open.cx + atlas.field.x[face] * open.scale, open.cy + atlas.field.y[face] * open.scale), { artist: atlas.people[face - 400] });
  const [name] = open.names;
  assert.deepEqual(hitTest(atlas, open, name.x, name.y), { place: name.place });
  assert.equal(hitTest(atlas, open, 2, 2), null);

  const quiet = open.half.findIndex((h, i) => i < 400 && h > 0 && h < 3);
  const x = open.cx + atlas.xs[quiet] * open.scale;
  const y = open.cy + atlas.ys[quiet] * open.scale;
  assert.deepEqual(hitTest(atlas, { ...open, names: [] }, x, y), { near: quiet });
});

test('the picked track stands out of the map, joined to what it sounds most like', () => {
  const { links, tiles, half } = buildScene(atlas, frame(view, 3));
  assert.ok(half[3] >= 11 && tiles.includes(3));
  assert.equal(links?.d.split('M').length, 6);
});

test('a hard flick can never throw the catalog off screen', () => {
  const view = { zoom: 2, panX: 0, panY: 0 };
  assert.equal(keepOnMap(view, atlas.bounds), view);
  const thrown = keepOnMap({ zoom: 2, panX: -40, panY: 30 }, atlas.bounds);
  assert.equal(-thrown.panX, atlas.bounds.x1);
  assert.equal(-thrown.panY, atlas.bounds.y0);
});

test('labels keep out from under the title chip and the zoom pill', () => {
  const keepOut = [{ x: 0, y: 0, w: size.width, h: 340 }];
  const scene = buildScene(atlas, { ...frame(view), keepOut });
  assert.ok(scene.labels.length > 0);
  for (const l of scene.labels) assert.ok(spotOf(scene, l).y - l.size / 2 >= 340, `${l.text} sits under the chip`);
});
