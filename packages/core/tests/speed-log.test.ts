import test from 'node:test';
import assert from 'node:assert/strict';
import { covered, createSpeedOutbox, SpeedLog, type SpeedReport } from '../src/speed-log.ts';
import { clearPlaybackEvents, playbackEvents, recordPlayback, tracePlayback, watchPlayback } from '../src/playback-diagnostics.ts';

const SONG = 'trk_t44345nyd7jmxfs5hxs4doch.3mhcdpr33zo22', OTHER = 'trk_gfrmhdmjvxn2sjedzboeudef.3n3penheadk2i';

/** A log on a clock the test moves; timers run when their time comes. */
function setup(playing = false) {
  let now = Date.UTC(2026, 11, 27, 4, 20);
  const began = now, timers: { at: number; run: () => void }[] = [], sent: SpeedReport[] = [];
  const log = new SpeedLog({
    screen: () => '(home)/track/[id]', playing: () => playing, holding: () => '3 screens open', events: () => [], network: async () => 'audio host 240ms, api 180ms',
    send: report => { sent.push(report); }, now: () => now, later: (run, ms) => { timers.push({ at: now + ms, run }); },
  });
  const settle = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      await new Promise(resolve => setImmediate(resolve));
      const next = timers.sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > until) break;
      timers.shift(); now = Math.max(now, next.at); next.run();
    }
    now = until;
  };
  return { log, sent, settle, began, at: () => now, step: (event: string, after = 0, fields = {}) => { now += after; log.event({ at: now, event, fields }); } };
}

function song(t: ReturnType<typeof setup>, by: string, track: string, [load, lookup, attach, audio, sound]: number[]) {
  t.step('press', 0, { by });
  t.step('load', load, { track });
  t.step('availability', lookup, { host: 'media.plyr.fm', media: 'audio/mpeg' });
  t.step('source attached', attach);
  t.step('media ready', audio);
  t.step('started', sound);
}

test('a slow start says how long each step took', async () => {
  const t = setup();
  song(t, 'play', SONG, [10, 100, 5, 200, 65]);
  t.log.block(t.at() + 100, 90);
  song(t, 'next', SONG, [20, 210, 4, 4310, 326]);
  await t.settle(1_000);
  assert.equal(t.sent.length, 1, 'the quick start stays on the device');
  const [report] = t.sent;
  assert.equal(report.error, 'slow start 4870ms by=next before_load=20ms lookup=210ms attach=4ms audio=4310ms sound=326ms app_busy=90ms at=2026-12-27T04:20:00Z');
  assert.equal(report.stage, 'startup');
  assert.equal(report.uri, 'at://did:plc:t44345nyd7jmxfs5hxs4doch/fm.plyr.track/3mhcdpr33zo22');
  assert.equal(report.host, 'media.plyr.fm');
  assert.equal(report.trail, 'just after: audio host 240ms, api 180ms | quicker starts before: 380ms play (same song)');
});

test('giving up on a song says which step it was stuck on', async () => {
  const t = setup();
  t.step('press', 0, { by: 'play' });
  t.step('load', 10, { track: SONG });
  t.step('press', 3_000, { by: 'next' });
  t.step('load', 10, { track: OTHER });
  t.step('availability', 90, { host: 'media.plyr.fm' });
  t.step('source attached', 5);
  t.step('press', 2_000, { by: 'pause' });
  await t.settle(1_000);
  assert.deepEqual(t.sent.map(report => report.error), [
    'no sound after 3010ms by=play before_load=10ms waiting_on_lookup=3000ms app_busy=0ms ended_by=next at=2026-12-27T04:20:00Z',
    'no sound after 2105ms by=next before_load=10ms lookup=90ms attach=5ms waiting_on_audio=2000ms app_busy=0ms ended_by=pause at=2026-12-27T04:20:03Z',
  ]);
});

test('skipping quickly, rewinding and a queue that restores itself are not slow starts', async () => {
  const t = setup(true);
  t.step('load', 0, { track: SONG });
  t.step('media ready', 300);
  for (let skip = 0; skip < 5; skip++) { t.step('press', 200, { by: 'next' }); t.step('load', 1, { track: SONG }); }
  t.step('started', 400);
  t.step('press', 60_000, { by: 'previous' });
  t.step('press', 5_000, { by: 'next' });
  await t.settle(5_000);
  assert.deepEqual(t.sent, []);
});

test('a resumed song is timed without a load, and an only-you song is never named', async () => {
  const t = setup();
  t.step('press', 0, { by: 'resume' });
  t.step('started', 1_500);
  song(t, 'play', 'private', [0, 0, 0, 2_000, 100]);
  await t.settle(1_000);
  assert.match(t.sent[0].error, /^slow start 1500ms by=resume sound=1500ms/);
  assert.equal(t.sent[1].uri, null);
  assert.equal(t.sent[1].onlyYou, true);
  assert.equal(t.sent[1].host, null);
});

test('one freeze is one report, with what kept the app busy', async () => {
  const t = setup(true);
  await t.settle(20_000);
  const from = t.at();
  t.log.block(from, 900);
  await t.settle(1_000);
  t.log.block(from + 1_000, 1_000);
  t.log.gap(from + 1_000, 750);
  t.log.tap(from + 200, 1_800);
  await t.settle(10_000);
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].stage, 'stall');
  assert.equal(t.sent[0].error, 'freeze 2000ms app_busy=1900ms longest=1000ms slow_frames=750ms slowest_frame=750ms slowest_tap=1800ms on=(home)/track/[id] playing=true at=2026-12-27T04:20:20Z');
  assert.equal(t.sent[0].trail, '3 screens open | busy: 0.0s+900ms 1.0s+1000ms');
});

test('a crawl of short blocks counts, launching and ordinary work do not', async () => {
  const t = setup();
  t.log.block(t.at(), 1_200);
  await t.settle(20_000);
  for (let at = 0; at < 8; at++) { t.log.block(t.at(), 200); await t.settle(1_000); }
  assert.equal(t.sent.length, 0);
  for (let at = 0; at < 8; at++) { t.log.block(t.at(), 400); await t.settle(500); }
  await t.settle(5_000);
  assert.equal(t.sent.length, 1);
  assert.match(t.sent[0].error, /app_busy=\d+ms longest=400ms/);
});

test('a screen that crawls while the code is idle is a freeze too', async () => {
  const t = setup();
  await t.settle(20_000);
  for (let frame = 0; frame < 30; frame++) { t.log.gap(t.at(), 150); await t.settle(200); }
  await t.settle(5_000);
  assert.equal(t.sent.length, 1);
  assert.match(t.sent[0].error, /app_busy=0ms longest=0ms slow_frames=\d{4}ms slowest_frame=150ms/);
});

test('an app closed while its screen stood still says how it was doing', async () => {
  const t = setup(true);
  await t.settle(20_000);
  t.log.gap(t.at() - 3_000, 3_000);
  assert.match(t.log.lastWords().error, /^closed or crashed while on screen, last answered at=\S+Z app_busy=0ms .* slow_frames=3000ms slowest_frame=3000ms .* playing=true$/);
});

test('reports fit what the server keeps', async () => {
  const t = setup();
  await t.settle(20_000);
  t.log.block(t.at(), 5_000);
  await t.settle(10_000);
  assert.ok(t.sent[0].error.length <= 240);
  assert.ok(t.sent[0].trail.length <= 1_600);
});

test('overlapping stretches count once', () => {
  assert.equal(covered([{ at: 0, ms: 100 }, { at: 50, ms: 100 }, { at: 400, ms: 100 }], 20, 450), 180);
});

test('while nobody watches, a trace keeps nothing', () => {
  clearPlaybackEvents();
  tracePlayback('press', { by: 'play' });
  assert.equal(playbackEvents().length, 0);
  const seen: string[] = [], stop = watchPlayback(event => { seen.push(event.event); throw new Error('broken watcher'); });
  tracePlayback('press', { by: 'play' });
  recordPlayback('load');
  stop();
  recordPlayback('started');
  assert.deepEqual(seen, ['press', 'load']);
  assert.equal(playbackEvents().length, 3);
  clearPlaybackEvents();
});

test('a report that did not arrive waits, in order, and is sent once', async () => {
  let kept: string | null = null, online = false;
  const arrived: string[] = [];
  const outbox = createSpeedOutbox<string>({ read: () => kept, write: value => { kept = value; } },
    async report => { await null; if (!online) throw new Error('offline'); arrived.push(report); });
  outbox.add('a');
  await new Promise(resolve => setImmediate(resolve));
  outbox.add('b');
  await new Promise(resolve => setImmediate(resolve));
  online = true;
  await Promise.all([outbox.flush(), outbox.flush()]);
  assert.deepEqual(arrived, ['a', 'b']);
  assert.equal(kept, '[]');
});
