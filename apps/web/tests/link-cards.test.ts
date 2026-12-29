import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import * as cardsModule from '../edge/cards.js';
import * as drawModule from '../edge/draw.js';

const { cardSvg, inkOn, loudness } = cardsModule as any;
const { draw, imageShape, png } = drawModule as any;
const wasm = async () => new WebAssembly.Module(await readFile(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')));

test('a wave has the shape of the sound, and none before it is measured', () => {
  const frames = Array.from({ length: 400 }, (_, at) => (at < 200 ? 40 : 220)).flatMap((level) => [level, level, level, level]);
  const heights = loudness(Uint8Array.from(frames), 48);
  assert.equal(heights.length, 48);
  assert.ok(heights[0] < heights[47]);
  assert.ok(heights.every((height: number) => height >= 0.1 && height <= 1));
  assert.equal(loudness(new Uint8Array(), 48), null);
  // shorter than the number of bars, or silent all the way through
  assert.ok(loudness(new Uint8Array(12).fill(9), 48).every(Number.isFinite));
  assert.ok(loudness(new Uint8Array(4000), 48).every(Number.isFinite));
});

test('the play button reads on any accent', () => {
  assert.equal(inkOn('#6a9fff'), '#0a0a0a');
  assert.equal(inkOn('#1d1d8f'), '#ffffff');
});

test('a tall cover stays whole, one behind it is square', () => {
  const svg = cardSvg({ scene: { kind: 'stack', front: { src: 'data:front', ratio: 0.5 }, behind: [{ src: 'data:back', ratio: 0.5 }] } });
  assert.match(svg, /href="data:front" x="472.5" y="60" width="255" height="510"/);
  const [, width, height] = /href="data:back" x="[\d.-]+" y="[\d.-]+" width="([\d.]+)" height="([\d.]+)"/.exec(svg)!;
  assert.equal(width, height);
});

test('a picture is read by its own header, and only at the size asked for', async () => {
  const square = await png({ data: new Uint8ClampedArray(4 * 4 * 2).fill(200), width: 4, height: 2 });
  assert.deepEqual(imageShape(square), { type: 'image/png', ratio: 2 });
  assert.equal((imageShape(new Uint8Array(await readFile(new URL('../static/previews/home.jpg', import.meta.url)))) as { type: string }).type, 'image/jpeg');
  assert.equal(imageShape(new TextEncoder().encode('<!doctype html><title>not found</title>')), null);
  const huge = square.slice();
  new DataView(huge.buffer).setUint32(16, 9000);
  assert.equal(imageShape(huge), null);
});

test('a cover that cannot be had leaves the track its wave', async () => {
  const realFetch = globalThis.fetch, { warn } = console, asked: string[] = [];
  globalThis.fetch = async () => new Response('gone', { status: 404 });
  console.warn = () => {};
  try {
    const plan = { scene: { kind: 'stack', front: { url: 'https://images.plyr.fm/images/gone.png', track: 'at://did:plc:a/fm.plyr.track/1' } }, ground: 'https://images.plyr.fm/images/gone.png', look: { accent: '#ea3b2e' }, play: true };
    const { card, whole } = await draw(plan, { wasm, waveform: async (uri: string) => { asked.push(uri); return { levels: btoa(String.fromCharCode(...new Uint8Array(400).fill(90))) }; } });
    assert.deepEqual(imageShape(card), { type: 'image/jpeg', ratio: 1200 / 630 });
    assert.equal(whole, false);
    assert.deepEqual(asked, ['at://did:plc:a/fm.plyr.track/1']);
  } finally { globalThis.fetch = realFetch; console.warn = warn; }
});
