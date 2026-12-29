// @ts-nocheck: bundled into the edge worker by scripts/build-edge.mjs
// Draws a link's picture (edge/cards.js) as a JPEG, inside the worker. Cloudflare's own image drawing can lay one
// picture over another but has no shapes, so it only sizes the covers here; resvg does the rest.
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import encodeJpeg from 'jpeg-js/lib/encoder.js';
import { displayUrl, thumbnailUrl } from '../../../packages/core/src/artwork.ts';
import { fitted, inkOf, matchAccent } from '../../../packages/core/src/icon-pack-pixels.ts';
import { doodleImage, loadIconPack, packFace, standingIcons, wearableIcons } from '../../../packages/core/src/icon-packs.ts';
import { backdropSvg, BLUE, cardSvg, HEIGHT, WIDTH } from './cards.js';

const COVER = 640, ICON = 128;
const LOAD_MS = 5_000;
const LARGEST = 3_000_000;

let engine;
/** `load` answers the compiled resvg module; Cloudflare only runs WebAssembly that came with the worker */
const ready = (load) => (engine ??= load().then(initWasm).catch((error) => { engine = undefined; throw error; }));

function render(svg, read) {
  const resvg = new Resvg(svg, { font: { loadSystemFonts: false } });
  try {
    const image = resvg.render();
    try { return read(image); } finally { image.free(); }
  } finally { resvg.free(); }
}

function dataUrl(type, bytes) {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return `data:${type};base64,${btoa(text)}`;
}

/** width over height from a JPEG's or PNG's own header; null when it's neither, or bigger than anything asked for here */
export function imageShape(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const shape = (type, width, height) => (width && height && Math.max(width, height) <= COVER * 2 ? { type, ratio: width / height } : null);
  if (bytes.length > 24 && view.getUint32(0) === 0x89504e47) return shape('image/png', view.getUint32(16), view.getUint32(20));
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return shape('image/jpeg', view.getUint16(at + 7), view.getUint16(at + 5));
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

async function bytesOf(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(LOAD_MS) });
  if (!response.ok || Number(response.headers.get('content-length')) > LARGEST) { await response.body?.cancel(); return null; }
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.length <= LARGEST ? bytes : null;
}

/** a cover or face, sized down and as a JPEG (resvg doesn't read WebP); null when it can't be had */
async function loadPicture(url) {
  const plyr = displayUrl(url, COVER, 1).replace(/\/cdn-cgi\/image\/[^/]+/, '');
  const options = { width: COVER, height: COVER, fit: 'scale-down', format: 'jpeg', quality: 85, background: '#141414', anim: false };
  const written = Object.entries(options).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join(',');
  for (const source of new Set([plyr, thumbnailUrl(plyr)])) {
    // the second address asks for the same picture where `cf` does nothing, like a worker on someone's laptop
    for (const [address, init] of [[source, { cf: { image: options } }], [`https://images.plyr.fm/cdn-cgi/image/${written}/${source}`, {}]]) {
      const bytes = await bytesOf(address, init).catch(() => null);
      const shape = bytes && imageShape(bytes);
      if (shape) return { src: dataUrl(shape.type, bytes), ratio: shape.ratio };
    }
  }
  return null;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => { for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
/** plain RGBA bytes as a PNG */
export async function png({ data, width, height }) {
  const rows = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const packed = new Uint8Array(await new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const head = new Uint8Array(13);
  new DataView(head.buffer).setUint32(0, width);
  new DataView(head.buffer).setUint32(4, height);
  head.set([8, 6], 8);
  const parts = [Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)];
  for (const [name, body] of [['IHDR', head], ['IDAT', packed], ['IEND', new Uint8Array()]]) {
    const chunk = new Uint8Array(body.length + 12), view = new DataView(chunk.buffer);
    view.setUint32(0, body.length);
    chunk.set([...name].map((letter) => letter.charCodeAt(0)), 4);
    chunk.set(body, 8);
    let crc = 0xffffffff;
    for (const byte of chunk.subarray(4, body.length + 8)) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    view.setUint32(body.length + 8, ~crc >>> 0);
    parts.push(chunk);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/** a doodl drawing the way the app shows it as an icon; a drawing in one plain ink takes the color of the text there */
async function loadIcon({ drawing, image }, { accent, colors, text }) {
  const bytes = await bytesOf(doodleImage(drawing.uri.split('/')[2], image));
  if (!bytes || !imageShape(bytes)) return null;
  const whole = render(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><image href="${dataUrl('image/png', bytes)}" width="256" height="256"/></svg>`, ({ pixels, width, height }) => {
    // resvg's pixels are already multiplied by how solid they are
    const data = new Uint8ClampedArray(pixels);
    for (let at = 0; at < data.length; at += 4) if (data[at + 3]) for (let part = 0; part < 3; part++) data[at + part] = (pixels[at + part] * 255) / pixels[at + 3];
    return { data, width, height };
  });
  const icon = fitted(whole, ICON);
  if (!icon) return null;
  const ink = inkOf(icon);
  if (ink === 'plain' || (ink === 'color' && colors === 'accent')) {
    const [red, green, blue] = [1, 3, 5].map((at) => parseInt(text.slice(at, at + 2), 16));
    for (let at = 0; at < icon.data.length; at += 4) { icon.data[at] = red; icon.data[at + 1] = green; icon.data[at + 2] = blue; }
    return dataUrl('image/png', await png(icon));
  }
  return dataUrl('image/png', await png(colors === 'accent' ? matchAccent(icon, accent) : icon));
}

/** the play button of the icon pack someone wears; null for plyr.fm's own */
async function loadPlay(look, accent) {
  const pack = await loadIconPack(look.icon_pack, AbortSignal.timeout(LOAD_MS));
  const [play] = await standingIcons(wearableIcons(pack?.icons ?? []).filter(({ slot }) => slot === 'play'));
  return play ? loadIcon(play, { accent, colors: look.icon_colors ?? 'accent', text: '#0a0a0a' }) : null;
}

async function loadPack(uri) {
  const pack = await loadIconPack(uri, AbortSignal.timeout(LOAD_MS));
  if (!pack) return [];
  const icons = new Map(pack.icons.map((icon) => [icon.slot, icon]));
  const face = packFace(Object.fromEntries(icons)).filter((slot) => icons.has(slot));
  const drawings = await Promise.all(face.map((slot) => loadIcon(icons.get(slot), { accent: BLUE, colors: 'drawn', text: '#f5f5f5' }).catch(() => null)));
  return drawings.filter(Boolean);
}

/**
 * The JPEG for a picture as link-preview.js describes it, and whether everything in it loaded.
 * `waveform` reads a track's levels.
 */
export async function draw({ scene, look, play, ground }, { waveform, wasm }) {
  const accent = look?.accent ?? BLUE;
  let whole = true;
  const missed = (error) => { whole = false; console.warn('link picture: something did not load', String(error)); return null; };
  const levels = (track) => (track ? waveform(track).then((answer) => (answer?.levels ? Uint8Array.from(atob(answer.levels), (letter) => letter.charCodeAt(0)) : null)) : Promise.resolve(null));
  const pictures = new Map();
  const load = (url) => pictures.get(url) ?? pictures.set(url, loadPicture(url)).get(url);
  const art = async ({ url, track }) => (url && (await load(url) ?? missed(url))) || { levels: await levels(track) };

  const [, front, behind, face, wave, back, drawings, drawing] = await Promise.all([
    ready(wasm),
    scene.front && art(scene.front),
    Promise.all((scene.behind ?? []).map(art)),
    scene.face && art(scene.face),
    scene.kind === 'wave' && levels(scene.track),
    ground && load(ground),
    scene.kind === 'icons' && loadPack(scene.pack).catch(missed),
    play && look?.icon_pack ? loadPlay(look, accent).catch(missed) : null
  ]);
  const loaded = { ...scene, front, behind, face, levels: wave || null, drawings: drawings || [] };
  if (scene.kind === 'icons' && !loaded.drawings.length) Object.assign(loaded, { kind: 'rings', logo: true });
  // resvg writes a PNG itself, and this one is tiny
  const backdrop = back ? render(backdropSvg(back.src), (image) => dataUrl('image/png', image.asPng())) : null;
  const card = render(cardSvg({ scene: loaded, accent, backdrop, play, drawing }), (image) => encodeJpeg({ data: image.pixels, width: WIDTH, height: HEIGHT }, 86).data);
  return { card: new Uint8Array(card), whole };
}
