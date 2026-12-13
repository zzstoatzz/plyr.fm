import test from 'node:test';
import assert from 'node:assert/strict';
import type { AudioStatus } from 'expo-audio';
import { parseRadio } from '@plyr/next-core/radio';
import type { QualifiedPlay } from '@plyr/next-core/listening-session';
import { createPlayerAccounting } from '../src/player-accounting.ts';

function fakePlayer() {
  let listener: ((status: AudioStatus) => void) | undefined;
  const player = {
    currentTime: 0, duration: 200, loop: false, playing: false, isLoaded: true,
    async seekTo(position: number) { player.currentTime = position; },
    addListener(_: 'playbackStatusUpdate', callback: (status: AudioStatus) => void) { listener = callback; return { remove: () => { listener = undefined; } }; },
  };
  const emit = (playing: boolean) => {
    player.playing = playing;
    listener?.({ playing, isBuffering: false, didJustFinish: false, isLive: false, playbackRate: 1 } as AudioStatus);
  };
  return { player, emit };
}

test('a radio song joined midway counts and reports like a queued track', async context => {
  let clock = 0;
  context.mock.method(performance, 'now', () => clock);
  const song = parseRadio({
    current: { id: 1, title: 'tide', artist: 'sea', artist_handle: 'sea.test', artist_did: 'did:plc:artistaaaaaaaaaaaaaaaaaa', stream_url: 'https://api.test/audio/a',
      duration: 200, artwork_url: null, atproto_record_uri: 'at://did:plc:artistaaaaaaaaaaaaaaaaaa/fm.plyr.track/3lradio', atproto_record_cid: 'bafy',
      created_at: '2026-01-01T00:00:00Z', like_count: 0, play_count: 0 },
    current_ends_at: null, progress_seconds: 50, up_next: [],
  }, 0, 0).currentSong!.track;
  const { player, emit } = fakePlayer();
  const accounting = createPlayerAccounting(player, () => 'f0e1d2c3-0000-4000-8000-000000000001');
  const plays: QualifiedPlay[] = [];
  const seen: [boolean, number][] = [];
  accounting.begin(song, { qualified: play => plays.push(play), observed: (playing, position) => seen.push([playing, position]) });

  await accounting.seekTo(50);
  for (let second = 0; second <= 31; second++) {
    clock = second * 1000;
    player.currentTime = 50 + second;
    emit(true);
  }
  assert.deepEqual(plays.map(play => play.trackId), [song.id], 'thirty seconds of a station counts once');
  assert.deepEqual(seen.at(-1), [true, 81], 'now playing follows the station position');

  emit(false);
  accounting.stop();
  emit(true);
  assert.equal(plays.length, 1);
  assert.deepEqual(seen.at(-1), [false, 81], 'nothing reports after leaving');
});
