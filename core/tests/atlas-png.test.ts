import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, inflateSync } from 'node:zlib';
import { pngUrl } from '../src/atlas/png.ts';

test('raw pixels come back out of the png unchanged', () => {
  const [w, h] = [200, 120];
  const pixels = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 31) % 256);
  const file = Buffer.from(pngUrl(pixels, w, h).split(',')[1], 'base64');
  const parts: Record<string, Buffer> = {};
  for (let at = 8; at < file.length;) {
    const size = file.readUInt32BE(at);
    const kind = file.toString('latin1', at + 4, at + 8);
    parts[kind] = file.subarray(at + 8, at + 8 + size);
    assert.equal(file.readUInt32BE(at + 8 + size), crc32(file.subarray(at + 4, at + 8 + size)));
    at += size + 12;
  }
  assert.deepEqual([parts.IHDR.readUInt32BE(0), parts.IHDR.readUInt32BE(4)], [w, h]);
  const rows = inflateSync(parts.IDAT);
  for (let y = 0; y < h; y++) assert.deepEqual([...rows.subarray(y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1))], [...pixels.subarray(y * w * 4, (y + 1) * w * 4)]);
});
