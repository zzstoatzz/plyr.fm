import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Auth } from '../src/auth-state.ts';
import type { createPublicPds } from '../src/pds.ts';
import type { RepoRpc } from '../src/publishing/repo-rpc.ts';
import { UPLOAD_PART_BYTES, type UploadOperation, type UploadStatus } from '../src/publishing/upload-model.ts';
import { CONVERTING, createUploadQueue } from '../src/publishing/upload-queue.ts';
import { transient } from '../src/publishing/upload-queue-model.ts';
import { phaseWord } from '../src/publishing/upload-pill.ts';
import { UploadRequestError, type UploadTransport } from '../src/publishing/upload-transport.ts';
import type { QueuedUploadDraft } from '../src/publishing/queued-upload-draft.ts';
import { headReader } from './audio-heads.ts';

const owner = 'did:plc:fixture';
const collection = 'fm.plyr.track';
const flac = (name: string) => ({ name: `${name}.flac`, type: 'audio/flac', size: 1, arrayBuffer: async () => new ArrayBuffer(1) });
const mp3 = (name: string) => ({ name: `${name}.mp3`, type: 'audio/mpeg', size: 1, arrayBuffer: async () => new ArrayBuffer(1) });

/** A queue against a fake upload service: each FLAC converts only when the test says so. */
function service() {
  let counter = 0, rkeys = 0;
  const events: string[] = [];
  const sessions = new Map<string, { state: UploadStatus['state']; convert: () => void }>();
  const converted = new Set<string>(), holding = new Set<string>();
  let saved: UploadOperation[] = [];
  const drafts = new Map<string, QueuedUploadDraft>();
  const published: string[] = [];
  const failures = new Map<string, unknown[]>();
  let pending: string[] = [];
  const status = (operation: UploadOperation): UploadStatus => {
    const session = sessions.get(operation.uploadId)!;
    const done = session.state === 'complete' || session.state === 'published';
    return {
      state: session.state, recoveryRequired: false, reservedBytes: 1, partSizeBytes: UPLOAD_PART_BYTES, partCount: 1,
      receivedParts: [], reservedDigests: [],
      ...(done ? { audioUrl: `https://audio.invalid/media/${operation.uploadId}`, rendition: { duration: 1, sizeBytes: 1, contentType: 'audio/mpeg', fileType: 'mp3' } } : {}),
    } as UploadStatus;
  };
  const rpc = { post: async (_method: string, { input, headers }: { input: ArrayBuffer; headers: Record<string, string> }) =>
    ({ ok: true, data: { blob: { $type: 'blob', ref: { $link: 'bafkreioriginal' }, mimeType: headers['content-type'], size: input.byteLength } } }) };
  const pds = {
    // like the real PDS client: no new address while an earlier create is unsettled
    reserveCreate: async (_kind: 'track', rkey?: string) => {
      if (pending.length) throw new Error('create unconfirmed');
      const key = rkey ?? `3${String(++rkeys).padStart(12, 'a')}`; return { owner, collection, rkey: key, uri: `at://${owner}/${collection}/${key}` };
    },
    uploadTrack: async (input: { title: string; addTo?: string }, _reserved: unknown, _draft: unknown, onStep?: (step: string) => void) => {
      const failure = failures.get(input.title)?.shift();
      if (failure) throw failure;
      for (const step of ['audio', 'cover', 'record', 'live']) onStep?.(step);
      events.push(`pds ${input.title}${input.addTo ? ` into ${input.addTo}` : ''}`); published.push(input.title); return { uri: '', status: 'indexed' };
    },
    albumOrganization: () => ({ appendUpload: async (album: string, uri: string) => { events.push(`join ${album} ${uri}`); } }),
    prepareTrackRecord: async (input: { title: string }) => ({ $type: collection, title: input.title }),
    pendingCreates: async () => pending.map(uri => ({ uri })),
    uploadedTrack: async (operation: UploadOperation) => {
      pending.push(`at://${owner}/${collection}/${operation.rkey}`);
      await settle(3);
      published.push(String(operation.record.title));
      return { state: 'accepted' };
    },
    dismissCreate: async ({ uri }: { uri: string }) => { pending = pending.filter(item => item !== uri); },
  } as unknown as ReturnType<typeof createPublicPds>;
  const queue = createUploadQueue({
    getAuth: () => ({ did: owner, rpc, uploadStorage: true }) as Auth<RepoRpc>,
    createPds: () => pds,
    measureAudioDuration: async () => 1,
    openUploadReader: headReader,
    sendParts: async (operation, _reader, transport, _hash, signal) => {
      events.push(`transfer ${operation.record.title}`);
      const cut = failures.get(`transfer ${operation.record.title}`)?.shift();
      if (cut) throw cut;
      if (holding.has(String(operation.record.title))) await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      signal.throwIfAborted();
      return transport.finish();
    },
    uploadStorage: {
      load: async () => saved,
      put: async value => { saved = [...saved.filter(item => item.uploadId !== value.uploadId), value]; },
      delete: async value => { saved = saved.filter(item => item.uploadId !== value.uploadId); },
    },
    queuedDrafts: {
      load: async () => [...drafts.values()],
      put: async draft => { drafts.set(draft.id, draft); },
      has: async draft => drafts.has(draft.id),
      take: async draft => drafts.delete(draft.id),
      withLock: async (_draft, task) => task(),
    },
    createUploadTransport: (_auth, operation, _current, signal) => {
      const request = (step: () => UploadStatus) => async () => { if (signal.aborted) throw new Error('aborted'); return step(); };
      return {
        start: request(() => {
          if (!sessions.has(operation.uploadId)) sessions.set(operation.uploadId, { state: 'transferring', convert: () => {} });
          return status(operation);
        }),
        finish: request(() => {
          const session = sessions.get(operation.uploadId)!;
          if (session.state === 'transferring') session.state = converted.has(String(operation.record.title)) ? 'complete' : 'processing';
          return status(operation);
        }),
        status: request(() => {
          const session = sessions.get(operation.uploadId)!;
          if (session.state === 'processing' && converted.has(String(operation.record.title))) session.state = 'complete';
          return status(operation);
        }),
        activate: request(() => { sessions.get(operation.uploadId)!.state = 'published'; return status(operation); }),
        cancel: async () => {
          const session = sessions.get(operation.uploadId)!;
          if (session.state === 'published') throw new UploadRequestError(409, 'published audio cannot be cancelled');
          events.push(`cancel ${operation.record.title}`);
          session.state = 'cancelled';
          return status(operation);
        },
      } as unknown as UploadTransport;
    },
    applyGenreTags: async () => {},
    randomUUID: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    sha256: async () => new ArrayBuffer(32),
  });
  return {
    queue, events, published, drafts, failures, saved: () => saved, pending: () => pending,
    state: (title: string) => [...sessions.entries()].find(([id]) => saved.some(item => item.uploadId === id && item.record.title === title))?.[1].state
      ?? [...sessions.values()].at(-1)?.state,
    convert: (title: string) => { converted.add(title); },
    hold: (title: string) => { holding.add(title); },
    phases: () => queue.snapshot().map(job => `${job.title}:${job.phase}`),
  };
}

async function settle(ticks = 20) { for (let tick = 0; tick < ticks; tick++) await setImmediate(); }

test('a FLAC album uploads each track while earlier ones are still converting', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  for (const title of ['one', 'two', 'three']) await f.queue.add({ file: flac(title), artist: 'fixture', title });
  await settle();
  // all three transferred though none has converted yet
  assert.deepEqual(f.events, ['transfer one', 'transfer two', 'transfer three']);
  assert.deepEqual(f.phases(), ['one:processing', 'two:processing', 'three:processing']);
  f.convert('two');
  context.mock.timers.tick(4_000);
  await settle();
  assert.deepEqual(f.phases(), ['one:processing', 'two:done', 'three:processing']);
  f.convert('one'); f.convert('three');
  context.mock.timers.tick(4_000);
  await settle();
  assert.deepEqual(f.phases(), ['one:done', 'two:done', 'three:done']);
  assert.deepEqual(f.published.sort(), ['one', 'three', 'two']);
  assert.deepEqual(f.saved(), []);
});

test('only a few tracks wait on the converter at once; the rest stay in line', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  const total = CONVERTING + 2;
  for (let track = 1; track <= total; track++) await f.queue.add({ file: flac(`t${track}`), artist: 'fixture', title: `t${track}` });
  await settle(40);
  assert.equal(f.events.length, CONVERTING);
  assert.deepEqual(f.phases().slice(CONVERTING), [`t${CONVERTING + 1}:waiting`, `t${total}:waiting`]);
  f.convert('t1');
  context.mock.timers.tick(4_000);
  await settle(40);
  assert.equal(f.events.at(-1), `transfer t${CONVERTING + 1}`);
});

test('stopping a track mid-conversion cancels its stored copy and lets go of its recovery entry', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  await f.queue.add({ file: flac('slow'), artist: 'fixture', title: 'slow' });
  await settle();
  const [job] = f.queue.snapshot();
  assert.equal(job.phase, 'processing');
  assert.equal(f.queue.stoppable(job.id), true);
  assert.equal(f.saved().length, 1);
  await f.queue.stop([job.id]);
  assert.deepEqual(f.queue.snapshot(), []);
  assert.deepEqual(f.saved(), []);
  assert.ok(f.events.includes('cancel slow'));
  // converting later publishes nothing: nobody is polling it any more
  f.convert('slow');
  context.mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(f.published, []);
});

test('stopping an album stops its waiting tracks before they upload, and the queue keeps working after', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  for (let track = 1; track <= CONVERTING + 2; track++) await f.queue.add({ file: flac(`a${track}`), artist: 'fixture', title: `a${track}` });
  await settle(40);
  const ids = f.queue.snapshot().map(job => job.id);
  await f.queue.stop(ids);
  assert.deepEqual(f.queue.snapshot(), []);
  assert.equal(f.drafts.size, 0);
  assert.deepEqual(f.saved(), []);
  assert.equal(f.events.filter(event => event.startsWith('transfer')).length, CONVERTING);
  assert.equal(f.events.filter(event => event.startsWith('cancel')).length, CONVERTING);
  // a fresh album, say the same songs as MP3s, starts right away
  await f.queue.add({ file: mp3('again'), artist: 'fixture', title: 'again' });
  await settle();
  assert.deepEqual(f.phases(), ['again:done']);
  assert.deepEqual(f.published, ['again']);
});

test('a stuck conversion never holds up a new upload', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  await f.queue.add({ file: flac('stuck'), artist: 'fixture', title: 'stuck' });
  await settle();
  await f.queue.add({ file: mp3('fresh'), artist: 'fixture', title: 'fresh' });
  await settle();
  assert.deepEqual(f.phases(), ['stuck:processing', 'fresh:done']);
});

test('the upload service turning away a third request in line is worth another try', () => {
  assert.equal(transient(new UploadRequestError(409, 'this upload is busy. try again in a moment.', 'upload operation in progress')), true);
  assert.equal(transient(new UploadRequestError(409, 'publication must be resolved before cancellation')), false);
});

test('stopping by an album slot\'s draft id finds its upload and its saved transfer', async () => {
  const f = service();
  await f.queue.add({ file: flac('left'), artist: 'fixture', title: 'left' });
  await settle();
  const [job] = f.queue.snapshot();
  const draftId = job.draftId!;
  // as after a reload: the saved transfer is all that remains
  await f.queue.stop([]);
  const saved = f.saved()[0];
  assert.equal(saved.draftId, draftId);
  await f.queue.stop([draftId]);
  assert.deepEqual(f.saved(), []);
  assert.ok(f.events.includes('cancel left'));
});

test('tracks keep starting while an earlier one publishes', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  const titles = ['one', 'two', 'three', 'four', 'five', 'six'];
  for (const title of titles) f.convert(title);
  for (const title of titles) await f.queue.add({ file: flac(title), artist: 'fixture', title });
  for (let round = 0; round < 20 && f.published.length < titles.length; round++) { await settle(); context.mock.timers.tick(4_000); }
  await settle();
  assert.deepEqual(f.phases().filter(phase => !phase.endsWith(':done')), []);
  assert.deepEqual([...f.published].sort(), [...titles].sort());
});

test('stopping an album while a track is writing its record leaves nothing that blocks the next album', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  f.convert('landing');
  await f.queue.add({ file: flac('landing'), artist: 'fixture', title: 'landing' });
  await f.queue.add({ file: flac('behind'), artist: 'fixture', title: 'behind' });
  for (let tick = 0; tick < 200 && !f.phases().includes('landing:publishing'); tick++) await setImmediate();
  const ids = f.queue.snapshot().map(job => job.id);
  await f.queue.stop(ids);
  await settle();
  // the track writing its record is up: it finishes and settles, the one behind it goes
  assert.deepEqual(f.published, ['landing']);
  assert.deepEqual(f.phases(), ['landing:done']);
  assert.deepEqual(f.saved(), []);
  f.convert('next');
  await f.queue.add({ file: flac('next'), artist: 'fixture', title: 'next' });
  for (let round = 0; round < 5; round++) { await settle(); context.mock.timers.tick(4_000); }
  await settle();
  assert.deepEqual(f.phases().filter(phase => phase.startsWith('next')), ['next:done']);
});

// Stopping is a race against every step a track takes (reserve, transfer, convert, write its record, settle),
// so stop the album after each possible number of steps and check that nothing it leaves behind can block the next one.
for (const converting of ['at once', 'later']) {
  test(`stopping an album at any step leaves nothing behind (conversion ${converting})`, async context => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const titles = ['s1', 's2', 's3'];
    for (let steps = 0; steps <= 120; steps++) {
      const f = service();
      if (converting === 'at once') for (const title of titles) f.convert(title);
      for (const title of titles) await f.queue.add({ file: flac(title), artist: 'fixture', title });
      for (let step = 0; step < steps; step++) { await setImmediate(); if (step % 10 === 9) context.mock.timers.tick(4_000); }
      await f.queue.stop(f.queue.snapshot().map(job => job.id));
      for (const title of titles) f.convert(title);
      for (let round = 0; round < 4; round++) { await settle(); context.mock.timers.tick(4_000); }
      const at = `stopped after ${steps} steps`;
      assert.deepEqual(f.phases().filter(phase => !phase.endsWith(':done')), [], `${at}: a stopped track is still running`);
      assert.deepEqual(f.pending(), [], `${at}: an unsettled create is left to block the next upload`);
      assert.deepEqual(f.saved(), [], `${at}: a saved transfer is left in upload recovery`);
      assert.equal(f.drafts.size, 0, `${at}: a queued draft is left behind`);
      // a track is up only if it finished as one
      assert.deepEqual(f.phases().map(phase => phase.split(':')[0]).sort(), [...f.published].sort(), `${at}: a published track was lost from the queue`);
      f.convert('next');
      await f.queue.add({ file: flac('next'), artist: 'fixture', title: 'next' });
      for (let round = 0; round < 4; round++) { await settle(); context.mock.timers.tick(4_000); }
      assert.ok(f.phases().includes('next:done'), `${at}: the next album's first track did not finish (${f.phases().join(', ')})`);
    }
  });
}

test('stopping an album mid-transfer leaves nothing that blocks the next album', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  f.hold('sending');
  for (const title of ['sending', 'second', 'third']) await f.queue.add({ file: flac(title), artist: 'fixture', title });
  await settle();
  assert.deepEqual(f.phases(), ['sending:uploading', 'second:waiting', 'third:waiting']);
  await f.queue.stop(f.queue.snapshot().map(job => job.id));
  await settle();
  assert.deepEqual(f.queue.snapshot(), []);
  assert.deepEqual(f.saved(), []);
  assert.equal(f.drafts.size, 0);
  f.convert('next');
  await f.queue.add({ file: flac('next'), artist: 'fixture', title: 'next' });
  for (let round = 0; round < 5; round++) { await settle(); context.mock.timers.tick(4_000); }
  await settle();
  assert.deepEqual(f.phases(), ['next:done']);
});

test('each upload says which step it is on, in order, on both routes', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  const words = new Map<string, string[]>();
  f.queue.subscribe(() => {
    for (const job of f.queue.snapshot()) {
      const seen = words.get(job.title) ?? [], word = phaseWord(job);
      if (seen.at(-1) !== word) words.set(job.title, [...seen, word]);
    }
  });
  await f.queue.add({ file: mp3('small'), artist: 'fixture', title: 'small' });
  await settle();
  assert.deepEqual(words.get('small'), ['up next', 'reading', 'audio', 'cover', 'record', 'live', 'up']);
  await f.queue.add({ file: flac('big'), artist: 'fixture', title: 'big' });
  await settle();
  f.convert('big');
  context.mock.timers.tick(4_000);
  await settle();
  assert.deepEqual(words.get('big'), ['up next', 'reading', 'original', 'converting', 'record', 'live', 'up']);
});

// what an OAuth session's fetch throws when the connection drops: a FetchRequestError, statusCode and request, no status
function droppedConnection() {
  return Object.assign(new Error('Network request failed'), { statusCode: 500, request: {} });
}

test('an upload whose connection drops part way tries again instead of failing', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  f.failures.set('cut', [droppedConnection()]);
  await f.queue.add({ file: mp3('cut'), artist: 'fixture', title: 'cut' });
  await settle();
  assert.deepEqual(f.phases(), ['cut:retrying']);
  context.mock.timers.tick(2_000);
  await settle();
  assert.deepEqual(f.phases(), ['cut:done']);
  assert.deepEqual(f.published, ['cut']);
});

test('a failed album track goes again as it was and joins the album made while it waited', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  const album = `at://${owner}/fm.plyr.list/3albumaaaaaaa`;
  f.failures.set('middle', [new Error('something odd')]);
  const id = await f.queue.add({ file: mp3('middle'), artist: 'fixture', title: 'middle' }, { owner, id: 'slot-middle', reservedRkey: '3middleaaaaaa' });
  await settle();
  assert.deepEqual(f.phases(), ['middle:failed']);
  assert.equal(f.queue.retryable(id), true);
  // the album was made from the other tracks; the saved draft now names it
  f.drafts.set('slot-middle', { ...f.drafts.get('slot-middle')!, addTo: album });
  await f.queue.retry(id);
  await settle();
  assert.deepEqual(f.phases(), ['middle:done']);
  assert.ok(f.events.includes(`pds middle into ${album}`));
  assert.ok(f.events.includes(`join ${album} at://${owner}/${collection}/3middleaaaaaa`));
  assert.equal(f.queue.retryable(id), false);
});

test('an upload already handed to recovery is not offered again from the queue', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  f.failures.set('gone', [new Error('something odd')]);
  const id = await f.queue.add({ file: mp3('gone'), artist: 'fixture', title: 'gone' });
  await settle();
  f.drafts.clear();
  await assert.rejects(f.queue.retry(id), /upload recovery/);
  assert.deepEqual(f.queue.snapshot(), []);
});

test('a refusal that needs a change first is not offered as try again, and a second tap queues nothing more', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  const { PlainError } = await import('../src/plain-error.ts');
  f.failures.set('refused', [new PlainError('sign in again to allow plyr.fm storage')]);
  f.failures.set('odd', [new Error('something odd')]);
  const refused = await f.queue.add({ file: mp3('refused'), artist: 'fixture', title: 'refused' });
  const odd = await f.queue.add({ file: mp3('odd'), artist: 'fixture', title: 'odd' });
  await settle();
  assert.equal(f.queue.retryable(refused), false);
  assert.equal(f.queue.retryable(odd), true);
  await Promise.all([f.queue.retry(odd), f.queue.retry(odd)]);
  await settle();
  assert.deepEqual(f.phases(), ['refused:failed', 'odd:done']);
});

test('a FLAC whose transfer to plyr.fm drops part way sends again and converts', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  f.failures.set('transfer big', [droppedConnection()]);
  f.convert('big');
  await f.queue.add({ file: flac('big'), artist: 'fixture', title: 'big' });
  await settle();
  assert.deepEqual(f.phases(), ['big:retrying']);
  context.mock.timers.tick(2_000);
  await settle(40);
  assert.deepEqual(f.phases(), ['big:done']);
  assert.equal(f.events.filter(event => event === 'transfer big').length, 2);
});

test('trying a failed track again keeps its place in the list', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  f.failures.set('two', [new Error('something odd')]);
  for (const title of ['one', 'two', 'three']) await f.queue.add({ file: mp3(title), artist: 'fixture', title, album: 'party' });
  await settle();
  assert.deepEqual(f.phases(), ['one:done', 'two:failed', 'three:done']);
  await f.queue.retry(f.queue.snapshot()[1].id);
  await settle();
  assert.deepEqual(f.phases(), ['one:done', 'two:done', 'three:done']);
});

test('finished singles with no album leave the list oldest first; a finished album leaves whole', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const f = service();
  for (const title of ['a1', 'a2', 'a3']) await f.queue.add({ file: mp3(title), artist: 'fixture', title, album: 'party' });
  for (let n = 1; n <= 5; n++) await f.queue.add({ file: mp3(`s${n}`), artist: 'fixture', title: `s${n}`, album: '' });
  await settle(60);
  assert.deepEqual(f.phases(), ['s2:done', 's3:done', 's4:done', 's5:done']);
});
