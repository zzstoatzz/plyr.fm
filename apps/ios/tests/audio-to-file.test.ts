import assert from 'node:assert/strict';
import test from 'node:test';
import { writeAudio } from '../src/audio-to-file.ts';

function target() {
  const bytes: number[] = [];
  let open = 0, closed = 0;
  return { bytes, state: () => ({ open, closed }), open: () => { open++; return { writeBytes: async (chunk: Uint8Array) => { bytes.push(...chunk); }, close: () => { closed++; } }; } };
}
function audio(...chunks: number[][]) {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ pull(controller) { const next = chunks.shift(); if (next) controller.enqueue(new Uint8Array(next)); else controller.close(); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  return { response: new Response(body), cancelled: () => cancelled };
}

test('writes every byte in order and closes the file', async () => {
  const file = target();
  await writeAudio(audio([1, 2], [3], [4, 5]).response, 5, file.open, () => {});
  assert.deepEqual(file.bytes, [1, 2, 3, 4, 5]);
  assert.deepEqual(file.state(), { open: 1, closed: 1 });
});

test('a length other than the record says is refused, and the file is closed', async () => {
  for (const size of [2, 4]) {
    const file = target();
    await assert.rejects(writeAudio(audio([1, 2], [3]).response, size, file.open, () => {}));
    assert.deepEqual(file.state(), { open: 1, closed: 1 });
  }
});

test('a refused answer opens no file', async () => {
  const file = target();
  await assert.rejects(writeAudio(new Response('no', { status: 403 }), 2, file.open, () => {}));
  assert.equal(file.state().open, 0);
});

test('throwing from step stops the download', async () => {
  const file = target(), source = audio([1], [2], [3]);
  await assert.rejects(writeAudio(source.response, 3, file.open, () => { if (file.bytes.length) throw new Error('superseded'); }), /superseded/);
  assert.deepEqual(file.bytes, [1]);
  assert.equal(source.cancelled(), true);
  assert.equal(file.state().closed, 1);
});
