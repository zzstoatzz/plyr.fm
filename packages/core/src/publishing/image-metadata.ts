/**
 * A picked cover or avatar with only what draws it: pixels, animation, color profile and which way up it is. Anything
 * else in the file is left out. Nothing is decoded or compressed again, so the picture itself is the same.
 *
 * packages/python's `_internal/images.py` does the same for the SDK, held to the same fixtures.
 */

const JPEG = [0xff, 0xd8, 0xff], PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], GIF = [0x47, 0x49, 0x46, 0x38];
/** PNG chunks beyond the critical ones that change what is drawn. */
const PNG_KEPT = new Set(['tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'mDCV', 'mDCv', 'cLLI', 'cLLi', 'sBIT', 'bKGD', 'hIST', 'pHYs', 'sPLT', 'acTL', 'fcTL', 'fdAT']);
const WEBP_KEPT = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
const GIF_APPS = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0', 'ICCRGBG1012']);

const starts = (bytes: Uint8Array, wanted: readonly number[], at = 0) => wanted.every((value, index) => bytes[at + index] === value);
const text = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function joined(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

/** What a picture's EXIF says about drawing it: its rotation, and whether its colors are Adobe RGB. */
type Drawn = { orientation: number; adobe: boolean };
const PLAIN: Drawn = { orientation: 1, adobe: false };

function drawnFrom(tiff: Uint8Array): Drawn {
  const drawn = { ...PLAIN };
  const order = text(tiff, 0, 2);
  if (tiff.length < 8 || (order !== 'II' && order !== 'MM')) return drawn;
  const little = order === 'II', data = view(tiff);
  const entry = (directory: number, wanted: number) => {
    if (directory < 8 || directory + 2 > tiff.length) return;
    const count = data.getUint16(directory, little);
    for (let index = 0; index < count; index++) {
      const at = directory + 2 + index * 12;
      if (at + 12 > tiff.length) return;
      if (data.getUint16(at, little) === wanted) return at + 8;
    }
  };
  const pointer = (directory: number, wanted: number) => {
    const at = entry(directory, wanted);
    return at === undefined ? 0 : data.getUint32(at, little);
  };
  const first = data.getUint32(4, little);
  const orientation = entry(first, 0x0112);
  if (orientation !== undefined) {
    const value = data.getUint16(orientation, little);
    if (value >= 1 && value <= 8) drawn.orientation = value;
  }
  const interop = entry(pointer(pointer(first, 0x8769), 0xa005), 1);
  drawn.adobe = interop !== undefined && text(tiff, interop, 3) === 'R03';
  return drawn;
}

/** EXIF holding only that, or nothing when the picture draws the same without it. */
function drawnTiff({ orientation, adobe }: Drawn): Uint8Array | undefined {
  if (orientation === 1 && !adobe) return;
  const short = (tag: number, value: number) => [tag >> 8, tag & 255, 0, 3, 0, 0, 0, 1, value >> 8, value & 255, 0, 0];
  const long = (tag: number, value: number) => [tag >> 8, tag & 255, 0, 4, 0, 0, 0, 1, 0, 0, 0, value];
  const end = [0, 0, 0, 0];
  const header = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8];
  if (!adobe) return new Uint8Array([...header, 0, 1, ...short(0x0112, orientation), ...end]);
  return new Uint8Array([...header,
    0, 2, ...short(0x0112, orientation), ...long(0x8769, 38), ...end,
    0, 2, ...short(0xa001, 0xffff), ...long(0xa005, 68), ...end,
    0, 1, 0, 1, 0, 2, 0, 0, 0, 4, 0x52, 0x30, 0x33, 0, ...end]);
}

const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];

function jpeg(bytes: Uint8Array): Uint8Array | undefined {
  const kept: Uint8Array[] = [];
  let drawn: Drawn | undefined, at = 2, scanned = false, jfif = 0;
  const finish = () => {
    const tiff = drawnTiff(drawn ?? PLAIN);
    const parts = [bytes.subarray(0, 2), ...kept];
    if (tiff) parts.splice(1 + jfif, 0, new Uint8Array([0xff, 0xe1, 0, tiff.length + 8, ...EXIF]), tiff);
    return joined(parts);
  };
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return;
    while (bytes[at + 1] === 0xff) at++;
    const marker = bytes[at + 1];
    // what follows the end is not this picture: a depth map, a clip, a second copy
    if (marker === 0xd9) { kept.push(bytes.subarray(at, at + 2)); return finish(); }
    if (at + 4 > bytes.length) break;
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd8)) return;
    const end = at + 2 + (bytes[at + 2] << 8 | bytes[at + 3]);
    if (end < at + 4 || end > bytes.length) break;
    const segment = bytes.subarray(at, end), body = at + 4;
    if (marker >= 0xe0 && marker <= 0xef) {
      if (marker === 0xe0 && text(bytes, body, 5) === 'JFIF\0' && !kept.length) {
        // without the small preview picture a JFIF header may carry
        kept.push(new Uint8Array([0xff, 0xe0, 0, 16, ...bytes.subarray(body, body + 12), 0, 0]));
        jfif = 1;
      } else if ((marker === 0xe2 && text(bytes, body, 12) === 'ICC_PROFILE\0') || (marker === 0xee && text(bytes, body, 5) === 'Adobe')) kept.push(segment);
      else if (marker === 0xe1 && !drawn && starts(bytes, EXIF, body)) drawn = drawnFrom(bytes.subarray(body + 6, end));
    } else if (marker !== 0xfe) kept.push(segment);
    at = end;
    if (marker !== 0xda) continue;
    scanned = true;
    let next = at;
    // inside a scan, ff 00 is a data byte and ff d0-d7 a restart; anything else is the next segment
    for (;;) {
      next = bytes.indexOf(0xff, next);
      if (next < 0 || next + 1 >= bytes.length) { next = bytes.length; break; }
      const following = bytes[next + 1];
      if (following === 0xff) { next++; continue; }
      if (following !== 0 && (following < 0xd0 || following > 0xd7)) break;
      next += 2;
    }
    kept.push(bytes.subarray(at, next));
    at = next;
  }
  // cut short after its picture data: browsers still draw it
  return scanned ? finish() : undefined;
}

function crc(bytes: Uint8Array) {
  let value = ~0;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = value >>> 1 ^ (value & 1 ? 0xedb88320 : 0);
  }
  return ~value >>> 0;
}

function png(bytes: Uint8Array): Uint8Array | undefined {
  const kept = [bytes.subarray(0, 8)], data = view(bytes);
  let at = 8, drawn: Drawn | undefined, pixels = false, afterHeader = 0, ended = false;
  while (!ended && at + 12 <= bytes.length) {
    const length = data.getUint32(at), type = text(bytes, at + 4, 4), end = at + 12 + length;
    if (end > bytes.length) break;
    if (type === 'eXIf') drawn ??= drawnFrom(bytes.subarray(at + 8, end - 4));
    // a capital first letter marks a chunk no reader may skip
    else if (/^[A-Z]/.test(type) || PNG_KEPT.has(type)) kept.push(bytes.subarray(at, end));
    if (type === 'IHDR') afterHeader = kept.length;
    if (type === 'IDAT') pixels = true;
    if (type === 'IEND') ended = true;
    at = end;
  }
  if (!afterHeader) return;
  // cut short: a last, partial run of pixels still draws
  if (!ended && at + 8 <= bytes.length && text(bytes, at + 4, 4) === 'IDAT') { kept.push(bytes.subarray(at)); pixels = true; }
  if (!pixels) return;
  const tiff = drawnTiff(drawn ?? PLAIN);
  if (tiff) {
    const chunk = new Uint8Array(tiff.length + 12);
    view(chunk).setUint32(0, tiff.length);
    chunk.set([0x65, 0x58, 0x49, 0x66], 4);
    chunk.set(tiff, 8);
    view(chunk).setUint32(tiff.length + 8, crc(chunk.subarray(4, tiff.length + 8)));
    kept.splice(afterHeader, 0, chunk);
  }
  return joined(kept);
}

function webp(bytes: Uint8Array): Uint8Array | undefined {
  const kept: Uint8Array[] = [], data = view(bytes);
  let at = 12, extended: Uint8Array | undefined, drawn: Drawn | undefined, pixels = false;
  while (at + 8 <= bytes.length) {
    const type = text(bytes, at, 4), length = data.getUint32(at + 4, true), end = at + 8 + length;
    if (end > bytes.length) return;
    if (type === 'VP8X' && !extended && length >= 10) kept.push(extended = bytes.slice(at, end));
    else if (type === 'EXIF') {
      const body = bytes.subarray(at + 8, end);
      drawn ??= drawnFrom(starts(body, EXIF) ? body.subarray(6) : body);
    } else if (WEBP_KEPT.has(type)) {
      kept.push(bytes.subarray(at, end));
      if (length & 1) kept.push(new Uint8Array(1));
      if (type === 'VP8 ' || type === 'VP8L' || type === 'ANMF') pixels = true;
    }
    at = end + (length & 1);
  }
  if (!pixels) return;
  const tiff = extended && drawnTiff(drawn ?? PLAIN);
  if (extended) extended[8] = extended[8] & ~0x0c | (tiff ? 0x08 : 0);
  if (tiff) {
    const head = new Uint8Array([0x45, 0x58, 0x49, 0x46, tiff.length, 0, 0, 0]);
    kept.push(head, tiff);
  }
  const out = joined([bytes.subarray(0, 12), ...kept]);
  view(out).setUint32(4, out.length - 8, true);
  return out;
}

function gif(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes.length < 13) return;
  const table = (flags: number) => flags & 0x80 ? 3 << (flags & 7) + 1 : 0;
  const blocks = (from: number) => {
    let next = from;
    while (next < bytes.length && bytes[next]) next += bytes[next] + 1;
    return next + 1;
  };
  let at = 13 + table(bytes[10]), pixels = false;
  const kept = [bytes.subarray(0, at)];
  while (at < bytes.length && bytes[at] !== 0x3b) {
    let end: number, keep = true;
    if (bytes[at] === 0x2c) {
      if (at + 10 > bytes.length) break;
      end = blocks(at + 11 + table(bytes[at + 9]));
      pixels = true;
    } else if (bytes[at] === 0x21) {
      end = blocks(at + 2);
      keep = bytes[at + 1] === 0xf9 || (bytes[at + 1] === 0xff && GIF_APPS.has(text(bytes, at + 3, 11)));
    } else break;
    if (keep) kept.push(bytes.subarray(at, end));
    at = end;
  }
  if (!pixels) return;
  // a file cut short mid-frame has no end to mark
  return joined(at > bytes.length ? kept : [...kept, new Uint8Array([0x3b])]);
}

/** The same picture with only what draws it, or undefined when it can't be read as one of the cover types. */
export function pictureOnly(bytes: Uint8Array): Uint8Array | undefined {
  if (starts(bytes, JPEG)) return jpeg(bytes);
  if (starts(bytes, PNG)) return png(bytes);
  if (starts(bytes, GIF)) return gif(bytes);
  if (bytes.length > 12 && text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') return webp(bytes);
}
