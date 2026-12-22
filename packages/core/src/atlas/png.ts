/** A picture made of raw pixels as a PNG data URL, for clients with no canvas to put pixels on. */
export function pngUrl(rgba: ArrayLike<number>, width: number, height: number): string {
  // each row starts with its filter: none
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) for (let k = 0; k < width * 4; k++) raw[y * (1 + width * 4) + 1 + k] = rgba[y * width * 4 + k];
  const header = new Uint8Array(13);
  header.set([...int32(width), ...int32(height), 8, 6]);
  const bytes = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), chunk('IHDR', header), chunk('IDAT', stored(raw)), chunk('IEND', new Uint8Array(0))];
  let text = '';
  for (const part of bytes) for (let i = 0; i < part.length; i += 4096) text += String.fromCharCode(...part.subarray(i, i + 4096));
  return `data:image/png;base64,${btoa(text)}`;
}

const int32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];

function chunk(kind: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 12);
  out.set(int32(body.length));
  out.set([...kind].map(c => c.charCodeAt(0)), 4);
  out.set(body, 8);
  out.set(int32(crc(out.subarray(4, body.length + 8))), body.length + 8);
  return out;
}

/** zlib, in blocks that skip compression */
function stored(raw: Uint8Array): Uint8Array {
  const most = 65535;
  const blocks = Math.max(1, Math.ceil(raw.length / most));
  const out = new Uint8Array(raw.length + blocks * 5 + 6);
  out.set([0x78, 0x01]);
  let at = 2;
  for (let b = 0; b < blocks; b++) {
    const part = raw.subarray(b * most, (b + 1) * most);
    out.set([b === blocks - 1 ? 1 : 0, part.length & 255, part.length >> 8, ~part.length & 255, (~part.length >> 8) & 255], at);
    out.set(part, at + 5);
    at += 5 + part.length;
  }
  let a = 1;
  let c = 0;
  for (const v of raw) {
    a = (a + v) % 65521;
    c = (c + a) % 65521;
  }
  out.set([c >> 8, c & 255, a >> 8, a & 255], at);
  return out;
}

function crc(bytes: Uint8Array): number {
  let c = ~0;
  for (const v of bytes) {
    c ^= v;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return ~c >>> 0;
}
