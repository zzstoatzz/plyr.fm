import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PILL_FINISHED_MS, PILL_LEAVING_MS, pillStore, pillView, type PillItem } from '../src/job-pill.ts';
import { reasonWord, uploadPillItems } from '../src/publishing/upload-pill.ts';
import type { UploadJobView } from '../src/publishing/upload-queue-model.ts';

function fakeTimers() {
  let now = 0;
  const due: { at: number; run: () => void; id: number }[] = [];
  let serial = 0;
  return {
    timers: { set: (run: () => void, ms: number) => { const id = ++serial; due.push({ at: now + ms, run, id }); return id; }, clear: (id: unknown) => { const i = due.findIndex(item => item.id === id); if (i >= 0) due.splice(i, 1); } },
    advance(ms: number) {
      now += ms;
      for (;;) { due.sort((a, b) => a.at - b.at); const next = due[0]; if (!next || next.at > now) return; due.shift(); next.run(); }
    },
  };
}
const item = (id: string, state: PillItem['state'], extra: Partial<PillItem> = {}): PillItem => ({ id, title: id, state, ...extra });

test('an album counts its tracks and calls itself by the album', () => {
  const view = pillView([item('a', 'done', { group: 'field recordings' }), item('b', 'moving', { group: 'field recordings', progress: 0.5 }), item('c', 'waiting', { group: 'field recordings' })], 'going')!;
  assert.equal(view.title, 'field recordings');
  assert.equal(view.label, '1/3');
  assert.deepEqual(view.arcs.map(arc => arc.fill), [1, 0.5, 0]);
});

test('one track shows its percent, then its title while it converts', () => {
  assert.equal(pillView([item('a', 'moving', { progress: 0.42 })], 'going')!.label, '42%');
  assert.equal(pillView([item('a', 'moving')], 'going')!.label, 'a');
});

test('paused only when nothing is moving', () => {
  assert.equal(pillView([item('a', 'paused'), item('b', 'waiting')], 'going')!.label, 'paused');
  assert.equal(pillView([item('a', 'paused'), item('b', 'moving')], 'going')!.paused, false);
});

test('a batch that lands grows, lingers, then leaves', () => {
  const clock = fakeTimers(), store = pillStore(clock.timers);
  store.update([item('a', 'moving'), item('b', 'waiting')]);
  assert.equal(store.view()!.stage, 'going');
  store.update([item('a', 'done'), item('b', 'done')]);
  assert.equal(store.view()!.stage, 'finished');
  assert.equal(store.view()!.label, 'up');
  clock.advance(PILL_FINISHED_MS);
  assert.equal(store.view()!.stage, 'leaving');
  clock.advance(PILL_LEAVING_MS);
  assert.equal(store.view(), undefined);
  // the queue still lists the finished jobs; they aren't news again
  store.update([item('a', 'done'), item('b', 'done')]);
  assert.equal(store.view(), undefined);
});

test('finished jobs the queue forgets stay counted', () => {
  const store = pillStore(fakeTimers().timers);
  store.update([item('a', 'moving'), item('b', 'waiting')]);
  store.update([item('a', 'done'), item('b', 'moving')]);
  store.update([item('b', 'moving')]);
  assert.equal(store.view()!.label, '1/2');
});

test('a stopped job leaves the batch', () => {
  const store = pillStore(fakeTimers().timers);
  store.update([item('a', 'moving'), item('b', 'waiting')]);
  store.update([item('a', 'moving')]);
  assert.equal(store.view()!.total, 1);
});

test('problems stay until dismissed, while running jobs carry on', () => {
  const clock = fakeTimers(), store = pillStore(clock.timers);
  store.update([item('a', 'moving'), item('b', 'moving')]);
  store.update([item('a', 'problem', { reason: 'offline' }), item('b', 'done')]);
  assert.equal(store.view()!.stage, 'problem');
  assert.equal(store.view()!.label, '1/2');
  clock.advance(60_000);
  assert.equal(store.view()!.stage, 'problem');
  store.dismiss();
  assert.equal(store.view(), undefined);
});

test('a new job after a finish starts a fresh batch', () => {
  const store = pillStore(fakeTimers().timers);
  store.update([item('a', 'moving')]);
  store.update([item('a', 'done')]);
  store.update([item('a', 'done'), item('n', 'waiting')]);
  assert.equal(store.view()!.total, 1);
  assert.equal(store.view()!.stage, 'going');
  // old finished and failed jobs the queue still lists stay out on later steps too
  store.update([item('a', 'done'), item('f', 'problem'), item('n', 'moving')]);
  assert.equal(store.view()!.total, 1);
  assert.equal(store.view()!.title, 'n');
});

test('upload jobs map to states, words and a share of the run', () => {
  const job = (phase: UploadJobView['phase'], extra: Partial<UploadJobView> = {}): UploadJobView => ({ id: phase, owner: 'did:plc:x', title: 'salt', phase, ...extra });
  const items = uploadPillItems([job('uploading', { progress: 0.5 }), job('processing'), job('retrying'), job('failed', { error: "plyr.fm can't be reached. check your connection and try again" }), job('done', { uri: 'at://x/fm.plyr.track/1', group: 'field recordings' })],
    true, undefined, uri => `/track/${uri.split('/').pop()}`);
  assert.deepEqual(items.map(entry => entry.state), ['moving', 'moving', 'paused', 'problem', 'done']);
  const [waiting, notInAlbum] = uploadPillItems([job('awaiting-publication'), job('done', { error: 'could not add it to the album' })]);
  assert.deepEqual([waiting.state, waiting.reason, notInAlbum.state, notInAlbum.reason], ['problem', 'almost', 'problem', 'not in album']);
  assert.equal(items[0].progress, 0.3);
  assert.equal(items[3].reason, 'offline');
  assert.equal(items[4].href, '/track/1');
  assert.equal(items[4].group, 'field recordings');
  assert.equal(uploadPillItems([job('uploading')], false)[0].state, 'paused');
});

test('reasons stay a word or two', () => {
  assert.equal(reasonWord('conversion failed. the original is kept'), 'won’t convert');
  assert.equal(reasonWord('this upload was stopped.'), 'stopped');
  assert.equal(reasonWord('audio files are limited to 1.5 GiB.'), 'too big');
  assert.equal(reasonWord('something else entirely'), 'failed');
  for (const text of ['offline', 'won’t convert', 'too big', 'sign in', 'not audio', 'stopped', 'busy', 'your pds', 'failed']) assert.ok(text.split(' ').length <= 2);
});

test('ring arcs leave gaps between tracks and merge when there are too many', async () => {
  const { ringArcs } = await import('../src/job-pill.ts');
  const ring = ringArcs([{ fill: 1, problem: false }, { fill: 0.5, problem: false }], 10);
  assert.equal(ring.arcs.length, 2);
  assert.ok(ring.arcs[0].length < ring.circumference / 2);
  assert.equal(ring.arcs[1].filled, ring.arcs[1].length / 2);
  assert.equal(ringArcs(Array.from({ length: 50 }, () => ({ fill: 1, problem: false })), 10).arcs.length, 1);
  assert.equal(ringArcs([{ fill: 0.3, problem: false }], 10).arcs[0].length, ring.circumference);
});

test('arriving part way through an album still counts the tracks already up', () => {
  const store = pillStore(fakeTimers().timers);
  store.update([item('a', 'done', { group: 'x' }), item('b', 'moving', { group: 'x' }), item('old', 'done')]);
  assert.equal(store.view()!.label, '1/2');
});
