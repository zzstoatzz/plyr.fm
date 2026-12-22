import assert from 'node:assert/strict';
import test from 'node:test';
import type { AtlasData } from '@plyr/next-core/atlas/types';
import { fitView, MAX_ZOOM, viewScale } from '@plyr/next-core/atlas/view';
import { between, headTo, keepOnMap, panBy, pinchBy, settle, still, strayed } from '../src/atlas/camera.ts';
import { buildScene, hitTest, prepareAtlas, project } from '../src/atlas/scene.ts';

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

test('a pinch keeps the point under the fingers in place once the map is drawn again', () => {
  const view = fitView(atlas.xs, atlas.ys, size.width, size.height);
  const before = project({ ...size, view });
  const focal: [number, number] = [120, 300];
  const [dx, dy] = before.toData(...focal);
  const live = panBy(pinchBy(pinchBy(still, 1.3, ...focal, view.zoom), 1.2, ...focal, view.zoom * 1.3), 15, -10);
  const after = project({ ...size, view: settle(view, live, size.width, size.height) });
  const [sx, sy] = after.toScreen(dx, dy);
  assert.ok(Math.abs(sx - (focal[0] + 15)) < 1e-6 && Math.abs(sy - (focal[1] - 10)) < 1e-6);
  assert.ok(Math.abs(viewScale(settle(view, live, size.width, size.height), size.width, size.height) / before.scale - 1.56) < 1e-9);
});

test('an eased zoom holds its focal point at every step', () => {
  const to = pinchBy(still, 2, 100, 200, 1);
  for (const t of [0.1, 0.5, 0.9]) {
    const at = between(still, to, t);
    assert.ok(Math.abs(at.tx + at.s * 100 - 100) < 1e-9 && Math.abs(at.ty + at.s * 200 - 200) < 1e-9);
  }
});

test('showing the whole map lands on the view it was fitted to', () => {
  const view = { zoom: 2, panX: 0.3, panY: -0.2 };
  const whole = fitView(atlas.xs, atlas.ys, size.width, size.height, { top: 90, bottom: 120, whole: true });
  const landed = settle(view, headTo(view, whole, size.width, size.height), size.width, size.height);
  for (const key of ['zoom', 'panX', 'panY'] as const) assert.ok(Math.abs(landed[key] - whole[key]) < 1e-9);
});

test('the map redraws before a pan or pinch shows past what was drawn', () => {
  assert.equal(strayed(panBy(still, 40, 0), size.width, size.height, 0.25), false);
  assert.equal(strayed(panBy(still, 120, 0), size.width, size.height, 0.25), true);
  assert.equal(strayed(pinchBy(still, 0.5, 195, 350, 4), size.width, size.height, 0.25), true);
});

test('zoom stays within the map limits', () => {
  assert.equal(pinchBy(still, 1000, 0, 0, 20).s, MAX_ZOOM / 20);
});

const frame = (view: { zoom: number; panX: number; panY: number }, selected = -1) => ({ ...size, view, overscan: 0.2, selected });

test('every track is drawn once, as a cover, a tile or a speck, and words never land on each other', () => {
  const view = fitView(atlas.xs, atlas.ys, size.width, size.height);
  for (const zoom of [view.zoom, 3, 8, 20]) {
    const scene = buildScene(atlas, frame({ ...view, zoom }));
    if (zoom === view.zoom) {
      const specks = scene.beads.reduce((n, b) => n + b.d.split('M').length - 1, 0);
      assert.equal(specks + scene.covers.length + scene.faces.length, scene.half.filter(h => h > 0).length);
      assert.equal(scene.faces.length, 4, 'every artist shows a face from the opening view');
      assert.ok(scene.names.length > 0, 'places are named from the opening view');
    }
    const boxes = scene.labels.map(l => ({ x: l.x, y: l.y, hw: l.text.length * l.size * 0.28, hh: l.size / 2 }));
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= a.hw + b.hw || Math.abs(a.y - b.y) >= a.hh + b.hh, `labels overlap at zoom ${zoom}`);
    }
  }
});

test('a track without art is a tile with a note', () => {
  const data = fixture();
  data.points[395].thumb = '';
  const bare = prepareAtlas(data);
  const scene = buildScene(bare, frame({ zoom: 20, panX: -bare.xs[395], panY: -bare.ys[395] }));
  assert.equal(scene.blanks.length, 1);
  assert.ok(!scene.covers.some(c => c.i === 395));
});

test('a tap picks a cover, opens a face, goes to a speck or a named place, and ignores empty map', () => {
  const near = { zoom: 12, panX: -atlas.xs[399], panY: -atlas.ys[399] };
  const close = buildScene(atlas, frame(near));
  assert.deepEqual(hitTest(atlas, close, size.width / 2, size.height / 2), { point: 399 });

  const open = buildScene(atlas, frame(fitView(atlas.xs, atlas.ys, size.width, size.height)));
  const [face] = open.faces;
  assert.deepEqual(hitTest(atlas, open, face.x, face.y), { artist: atlas.people[face.i] });
  const [name] = open.names;
  assert.deepEqual(hitTest(atlas, open, name.x, name.y), { place: name.place });
  assert.equal(hitTest(atlas, open, 2, 2), null);

  const quiet = open.half.findIndex((h, i) => i < 400 && h > 0 && h < 3);
  const x = open.cx + atlas.xs[quiet] * open.scale;
  const y = open.cy + atlas.ys[quiet] * open.scale;
  assert.deepEqual(hitTest(atlas, { ...open, names: [] }, x, y), { near: quiet });
});

test('the picked track stands out of the map, joined to what it sounds most like', () => {
  const view = fitView(atlas.xs, atlas.ys, size.width, size.height);
  const { selection, covers } = buildScene(atlas, frame(view, 3));
  assert.ok(selection && selection.half >= 11);
  assert.equal(selection.links.split('M').length - 1, 5);
  assert.ok(!covers.some(c => c.i === 3));
});

test('a hard flick can never throw the catalog off screen', () => {
  const view = { zoom: 2, panX: 0, panY: 0 };
  assert.equal(keepOnMap(view, atlas.bounds), view);
  const thrown = keepOnMap({ zoom: 2, panX: -40, panY: 30 }, atlas.bounds);
  assert.equal(-thrown.panX, atlas.bounds.x1);
  assert.equal(-thrown.panY, atlas.bounds.y0);
});

test('labels keep out from under the title chip and the zoom pill', () => {
  const view = fitView(atlas.xs, atlas.ys, size.width, size.height);
  const keepOut = [{ x: 0, y: 0, w: size.width, h: 340 }];
  const scene = buildScene(atlas, { ...frame(view), keepOut });
  assert.ok(scene.labels.length > 0);
  for (const l of scene.labels) assert.ok(l.y - l.size / 2 >= 340, `${l.text} sits under the chip`);
});
