type Audio = { ok: boolean; body: ReadableStream<Uint8Array> | null };
type Handle = { writeBytes(bytes: Uint8Array): Promise<void>; close(): void };

/** Writes an audio response of exactly `size` bytes. `step` runs around every read; throwing from it stops the download. */
export async function writeAudio(response: Audio, size: number, open: () => Handle, step: () => void): Promise<void> {
  if (!response.ok || !response.body) throw new Error('the audio was refused');
  const reader = response.body.getReader();
  let written = 0;
  try {
    const handle = open();
    try {
      while (true) {
        step();
        const chunk = await reader.read();
        step();
        if (chunk.done) break;
        written += chunk.value.byteLength;
        if (written > size) throw new Error('more audio than its record says');
        await handle.writeBytes(chunk.value);
      }
    } finally { handle.close(); }
    if (written !== size) throw new Error('incomplete audio');
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
