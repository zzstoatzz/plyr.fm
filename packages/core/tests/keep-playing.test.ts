import test from 'node:test';
import assert from 'node:assert/strict';
import { keepPlayingSource, savedKeepPlaying } from '../src/keep-playing.ts';
import { QueueContinuation } from '../src/queue-continuation.ts';
import type { Track } from '../src/api.ts';

const track = (id: string, tags: string[] = []) => ({ id, record: { uri: `at://did:plc:a/fm.plyr.track/${id}` }, metadata: { tags }, access: { visibility: 'public' } }) as unknown as Track;

function fakeApi(calls: string[]) {
  return {
    actorLikes: async (did: string) => { calls.push(`likes ${did}`); return { object: 'list' as const, data: [track('liked')], has_more: false }; },
    suggestions: async (seeds: string[]) => { calls.push(`suggest ${seeds.length}`); return { object: 'track_suggestions' as const, data: [track('close'), track('close-ai', ['AI'])] }; },
    chart: async (period: string) => { calls.push(`chart ${period}`); return { period, data: [{ rank: 1, period_like_count: 0, all_time_like_count: 0, track: track(`top-${period}`) }, { rank: 2, period_like_count: 0, all_time_like_count: 0, track: track(`ai-${period}`, ['ai']) }] }; },
    tracks: async (p: { cursor?: string; hidden_tag?: string[] }) => { calls.push(`latest ${p.cursor ?? '-'} ${JSON.stringify(p.hidden_tag ?? null)}`); return { object: 'list' as const, data: [track(`new-${p.cursor ?? 0}`)], has_more: true, next_cursor: 'c2' }; }
  };
}

test('signed out, keep playing starts at the top tracks and never needs an account', async () => {
  const calls: string[] = [];
  const source = keepPlayingSource(fakeApi(calls), { did: () => undefined, hiddenTags: () => undefined });
  const week = await source(undefined);
  assert.deepEqual(week.data.map(item => item.id), ['top-week']);
  assert.equal(week.next_cursor, 'top:all');
  const all = await source(week.next_cursor!);
  assert.deepEqual(all.data.map(item => item.id), ['top-all_time']);
  const latest = await source(all.next_cursor!);
  assert.deepEqual(latest.data.map(item => item.id), ['new-0']);
  assert.equal(latest.next_cursor, 'latest:c2');
  await source(latest.next_cursor!);
  assert.deepEqual(calls, ['chart week', 'chart all_time', 'latest - null', 'latest c2 null']);
});

test('signed in, keep playing starts close to your likes, then the top tracks', async () => {
  const calls: string[] = [];
  const source = keepPlayingSource(fakeApi(calls), { did: () => 'did:plc:me', hiddenTags: () => undefined });
  const first = await source(undefined);
  assert.deepEqual(first.data.map(item => item.id), ['close']);
  assert.equal(first.next_cursor, 'top:week');
  assert.deepEqual(calls, ['likes did:plc:me', 'suggest 1']);
});

test('your hidden tags hold at every stage, and showing ai lets it through', async () => {
  const calls: string[] = [];
  const shown = keepPlayingSource(fakeApi(calls), { did: () => undefined, hiddenTags: () => ['rock'] });
  assert.deepEqual((await shown('top:week')).data.map(item => item.id).sort(), ['ai-week', 'top-week']);
  await shown('latest:');
  assert.equal(calls.at(-1), 'latest - ["rock"]');
});

test('a track sold or shared with some people is never queued, at any stage', async () => {
  const closed = { ...track('closed'), access: { visibility: 'public', space_uri: 'at://did:plc:a/space/fm.plyr.next.audio/closed' } } as Track;
  const entry = (item: Track) => ({ rank: 1, period_like_count: 0, all_time_like_count: 0, track: item });
  const source = keepPlayingSource({
    ...fakeApi([]),
    suggestions: async () => ({ object: 'track_suggestions', data: [closed, track('open')] }),
    chart: async period => ({ period, data: [entry(closed), entry(track('open'))] }),
    tracks: async () => ({ object: 'list', data: [closed, track('open')], has_more: false })
  } as Parameters<typeof keepPlayingSource>[0], { did: () => 'did:plc:me', hiddenTags: () => undefined });
  for (const stage of ['for-you', 'top:week', 'top:all', 'latest:']) assert.deepEqual((await source(stage)).data.map(item => item.id), ['open'], stage);
});

test('a newest-first cursor saved before the stages existed keeps paging', async () => {
  const calls: string[] = [];
  const source = keepPlayingSource(fakeApi(calls), { did: () => undefined, hiddenTags: () => undefined });
  await source('old-cursor');
  assert.deepEqual(calls, ['latest old-cursor null']);
});

test('the continuation fills a queue tail from the top tracks for a signed-out listener', async () => {
  const reader = new QueueContinuation(keepPlayingSource(fakeApi([]), { did: () => undefined, hiddenTags: () => undefined }));
  await reader.prefetch(new Set(['top-week']));
  assert.deepEqual(reader.peek(new Set(['top-week'])).map(item => item.id), ['top-all_time', 'new-0']);
});

test('a stage that fails hands over to the next one', async () => {
  const calls: string[] = [];
  const api = { ...fakeApi(calls), chart: async () => { throw new Error('down'); } };
  const source = keepPlayingSource(api, { did: () => undefined, hiddenTags: () => undefined });
  const week = await source(undefined);
  assert.deepEqual(week.data, []);
  assert.equal(week.next_cursor, 'top:all');
  const reader = new QueueContinuation(source);
  await reader.prefetch(new Set());
  assert.deepEqual(reader.peek(new Set()).map(item => item.id), ['new-0']);
});

test('hidden tags match however the track spells them, and ai hides ai artists on the charts', async () => {
  let asked: unknown;
  const api = { ...fakeApi([]), chart: async (period: string, _limit?: number, _signal?: AbortSignal, options?: unknown) => { asked = options; return { period, data: [{ rank: 1, period_like_count: 0, all_time_like_count: 0, track: track('spaced', [' AI ']) }] }; } };
  const source = keepPlayingSource(api, { did: () => undefined, hiddenTags: () => undefined });
  assert.deepEqual((await source('top:week')).data, []);
  assert.deepEqual(asked, { excludeAiArtists: true });
});

test('a saved off only counts once the listener chose it', () => {
  assert.equal(savedKeepPlaying(false, false), undefined);
  assert.equal(savedKeepPlaying(false, true), false);
  assert.equal(savedKeepPlaying(true, false), true);
  assert.equal(savedKeepPlaying(undefined, true), undefined);
});

test('nothing by a blocked account is queued, at any stage', async () => {
  const by = (id: string, did: string) => ({ ...track(id), artist: { did } }) as unknown as Track;
  const api = { ...fakeApi([]),
    chart: async (period: string) => ({ period, data: [{ rank: 1, period_like_count: 0, all_time_like_count: 0, track: by('kept', 'did:plc:ok') }, { rank: 2, period_like_count: 0, all_time_like_count: 0, track: by('gone', 'did:plc:blocked') }] }),
    tracks: async () => ({ object: 'list' as const, data: [by('newer', 'did:plc:blocked')], has_more: false }) };
  const source = keepPlayingSource(api, { did: () => undefined, hiddenTags: () => undefined, blocked: () => new Set(['did:plc:blocked']) });
  assert.deepEqual((await source('top:week')).data.map(item => item.id), ['kept']);
  assert.deepEqual((await source('latest:')).data, []);
});
