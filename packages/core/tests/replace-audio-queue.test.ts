import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Auth } from '../src/auth-state.ts';
import type { createPublicPds } from '../src/pds.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';
import { UPLOAD_PART_BYTES, type UploadOperation, type UploadStatus } from '../src/publishing/upload-model.ts';
import { createUploadQueue } from '../src/publishing/upload-queue.ts';
import { jobLine } from '../src/publishing/upload-queue-model.ts';
import { uploadIsland } from '../src/publishing/upload-island.ts';
import type { UploadTransport } from '../src/publishing/upload-transport.ts';
import { headReader } from './audio-heads.ts';

const owner = 'did:plc:fixture';
const uri = `at://${owner}/fm.plyr.track/3track`;
const file = (name: string, type: string) => ({ name, type, size: 1, arrayBuffer: async () => new ArrayBuffer(1) });

function harness(record: Record<string, unknown> = { $type: 'fm.plyr.track', title: 'song', audioBlob: { $type: 'blob', ref: { $link: 'old' }, mimeType: 'audio/mpeg', size: 1 }, fileType: 'mp3' }) {
  const writes: unknown[] = [], events: string[] = [];
  let state: UploadStatus['state'] = 'transferring', hold = false;
  const status = (operation: UploadOperation): UploadStatus => ({
    state, recoveryRequired: false, reservedBytes: 1, partSizeBytes: UPLOAD_PART_BYTES, partCount: 1, receivedParts: [], reservedDigests: [],
    ...(state === 'complete' || state === 'published' ? { audioUrl: `https://audio.invalid/media/${operation.uploadId}`, rendition: { duration: 61, sizeBytes: 1, contentType: 'audio/mpeg', fileType: 'mp3' } } : {}),
  } as UploadStatus);
  const rpc = { post: async (_method: string, { input, headers }: { input: ArrayBuffer; headers: Record<string, string> }) =>
    ({ ok: true, data: { blob: { $type: 'blob', ref: { $link: 'new' }, mimeType: headers['content-type'], size: input.byteLength } } }) };
  let refuse: Error | undefined;
  const pds = {
    myTrack: async () => ({ uri, cid: 'bafyold', value: record }),
    replaceTrackAudio: async (target: string, audio: unknown) => { assert.equal(target, uri); if (refuse) throw refuse; writes.push(audio); return 'indexed'; },
  } as unknown as ReturnType<typeof createPublicPds>;
  const queue = createUploadQueue({
    getAuth: () => ({ did: owner, rpc, uploadStorage: true }) as Auth<RepoRpc>,
    createPds: () => pds,
    measureAudioDuration: async () => 61,
    openUploadReader: headReader,
    sendParts: async (_operation, _reader, transport, _hash, signal) => {
      events.push('transfer');
      while (hold) { signal.throwIfAborted(); await setImmediate(); }
      signal.throwIfAborted();
      return transport.finish();
    },
    uploadStorage: { load: async () => [], put: async () => { events.push('saved for recovery'); }, delete: async () => {} },
    queuedDrafts: { load: async () => [], put: async () => {}, has: async () => false, take: async () => false, withLock: async (_draft, task) => task() },
    createUploadTransport: (_auth, operation) => ({
      start: async () => status(operation),
      finish: async () => { state = 'complete'; return status(operation); },
      status: async () => status(operation),
      activate: async () => { state = 'published'; events.push('activate'); return status(operation); },
      cancel: async () => { state = 'cancelled'; events.push('cancel'); return status(operation); },
    }) as unknown as UploadTransport,
    applyGenreTags: async () => {},
    randomUUID: () => '00000000-0000-4000-8000-000000000001',
    sha256: async () => new ArrayBuffer(32),
  });
  return { queue, writes, events, hold: (value: boolean) => { hold = value; }, refuse: (error: Error) => { refuse = error; } };
}

async function settle(ticks = 40) { for (let tick = 0; tick < ticks; tick++) await setImmediate(); }

test('a FLAC replacement converts through plyr.fm storage and only then points the track at it, original kept', async () => {
  const { queue, writes, events } = harness();
  await queue.replaceAudio(uri, file('take2.flac', 'audio/flac'), 'song');
  await settle();
  const [job] = queue.snapshot();
  assert.equal(job.phase, 'done');
  assert.equal(job.kind, 'replace');
  assert.deepEqual(writes, [{ audioUrl: 'https://audio.invalid/media/00000000-0000-4000-8000-000000000001',
    original: { $type: 'blob', ref: { $link: 'new' }, mimeType: 'audio/flac', size: 1 }, fileType: 'mp3', duration: 61 }]);
  assert.deepEqual(events, ['transfer', 'activate'], 'nothing saved as a new-upload recovery entry');
  assert.equal(jobLine(job), '"song" plays its new audio');
  assert.equal(uploadIsland(job)?.summary, 'replaced');
});

test('an MP3 replacement goes straight to the PDS as a blob', async () => {
  const { queue, writes, events } = harness();
  await queue.replaceAudio(uri, file('take2.mp3', 'audio/mpeg'), 'song');
  await settle();
  assert.equal(queue.snapshot()[0].phase, 'done');
  assert.equal(writes.length, 1);
  const audio = writes[0] as { blob: { ref: { $link: string } }; fileType: string };
  assert.equal(audio.blob.ref.$link, 'new');
  assert.equal(audio.fileType, 'mp3');
  assert.deepEqual(events, []);
});

test('stopping a replacement before its last step leaves the track on its old audio and drops the storage copy', async () => {
  const { queue, writes, events, hold } = harness();
  hold(true);
  const id = await queue.replaceAudio(uri, file('take2.flac', 'audio/flac'), 'song');
  await settle();
  assert.equal(queue.stoppable(id), true);
  await queue.stop([id]);
  await settle();
  assert.deepEqual(writes, []);
  assert.ok(events.includes('cancel'));
  assert.equal(queue.snapshot().length, 0);
});

test('a protected track keeps its audio and says why in plain words', async () => {
  const { queue, writes } = harness({ $type: 'fm.plyr.track', title: 'song', audioSpace: 'at://space', fileType: 'mp3' });
  await queue.replaceAudio(uri, file('take2.mp3', 'audio/mpeg'), 'song');
  await settle();
  const [job] = queue.snapshot();
  assert.equal(job.phase, 'failed');
  assert.equal(jobLine(job), '"song" kept its old audio: replace protected or restricted audio in the current app');
  assert.deepEqual(writes, []);
});

test('one replacement per track at a time, and only your own tracks', async () => {
  const { queue, hold } = harness();
  hold(true);
  await queue.replaceAudio(uri, file('take2.flac', 'audio/flac'), 'song');
  await assert.rejects(queue.replaceAudio(uri, file('take3.flac', 'audio/flac'), 'song'), /already getting new audio/);
  await assert.rejects(queue.replaceAudio('at://did:plc:other/fm.plyr.track/3x', file('a.mp3', 'audio/mpeg'), 'x'), /your own tracks/);
  hold(false);
});

test('a replacement that fails after its bytes are in drops its storage copy instead of holding an upload slot', async () => {
  const { queue, events, refuse } = harness();
  const { TrackRevisionConflict } = await import('../src/publishing/track-edits.ts');
  refuse(new TrackRevisionConflict());
  await queue.replaceAudio(uri, file('take2.flac', 'audio/flac'), 'song');
  await settle();
  assert.equal(queue.snapshot()[0].phase, 'failed');
  assert.ok(events.includes('cancel'));
});

test('an editor can ask first, so a refused file never leaves the details half saved', async () => {
  const { queue } = harness();
  await assert.rejects(queue.checkReplacement(uri, file('cover.png', 'audio/mpeg')), /isn't audio plyr.fm can read/);
  assert.equal(queue.snapshot().length, 0);
});
