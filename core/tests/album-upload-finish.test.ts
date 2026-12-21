import assert from 'node:assert/strict';
import { test } from 'node:test';
import { albumUploadFinisher } from '../src/publishing/album-upload-finish.ts';

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('the change that finishes the last track while a run is reading still makes the album', async () => {
  // the run started on the next-to-last change sees the last track still publishing; the last change lands mid-run
  let lastTrackDone = false, made = 0, release!: () => void;
  const finisher = albumUploadFinisher<string>({
    run: async () => {
      const done = lastTrackDone;
      if (!made && !release) await new Promise<void>(resolve => { release = resolve; });
      if (done) made++;
    }
  });
  const first = finisher.request('did:plc:a');
  await tick();
  lastTrackDone = true;
  void finisher.request('did:plc:a');
  release();
  await first;
  assert.equal(made, 1);
});

test('changes during one run fold into a single rerun', async () => {
  let runs = 0, release!: () => void;
  const finisher = albumUploadFinisher<string>({
    run: async () => { runs++; if (runs === 1) await new Promise<void>(resolve => { release = resolve; }); }
  });
  const first = finisher.request('did:plc:a');
  await tick();
  for (let change = 0; change < 5; change++) void finisher.request('did:plc:a');
  release();
  await first;
  assert.equal(runs, 2);
});

test('a failed run tries again on its own a bounded number of times', async () => {
  const scheduled: (() => void)[] = [];
  let runs = 0;
  const reported: unknown[] = [];
  const finisher = albumUploadFinisher<string>({
    run: async () => { runs++; if (runs <= 3) throw new Error('cover upload failed'); },
    attempts: 3,
    schedule: callback => { scheduled.push(callback); },
    onFailed: (_owner, failure) => { reported.push(failure instanceof Error ? failure.message : failure); }
  });
  await finisher.request('did:plc:a');
  while (scheduled.length) { scheduled.shift()!(); await tick(); await tick(); }
  assert.equal(runs, 3);
  // the last failure is reported once every attempt is spent, so the screen can say so; a later success clears it
  assert.deepEqual(reported, ['cover upload failed']);
  await finisher.request('did:plc:a');
  assert.deepEqual(reported, ['cover upload failed', undefined]);
});

test('accounts finish independently', async () => {
  const seen: string[] = [];
  const finisher = albumUploadFinisher<string>({ run: async owner => { seen.push(owner); } });
  await Promise.all([finisher.request('did:plc:a'), finisher.request('did:plc:b')]);
  assert.deepEqual(seen.sort(), ['did:plc:a', 'did:plc:b']);
});
