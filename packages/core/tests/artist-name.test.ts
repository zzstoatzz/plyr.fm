import assert from 'node:assert/strict';
import test from 'node:test';
import type { Track } from '../src/api.ts';
import { artistName } from '../src/artist-name.ts';
import { downloadFilename } from '../src/downloads/model.ts';
import { tealPlay } from '../src/teal-scrobble.ts';

const did = 'did:plc:artist';
const by = (display_name: string, artist_name: string | null | undefined, handle = 'jonesy.test'): Track => ({
  object: 'track', id: 'trk_1', record: { uri: `at://${did}/fm.plyr.track/1`, cid: 'c', revision: null, collection: 'fm.plyr.track', rkey: '1' },
  metadata: { title: 'Merch', artist_name, description: null, album: null, duration_seconds: 60, created_at: '2026-12-01T00:00:00Z' },
  artist: { did, profile: { handle, display_name, avatar_url: null } },
  media: {}, access: { visibility: 'public', download_policy: 'open' }, metrics: { play_count: 0, like_count: 0 },
});

test('a renamed artist shows their current name, not the one saved at upload', () => {
  assert.equal(artistName(by('☘ Jonesy', 'Olēka')), '☘ Jonesy');
});

test('the saved name stands in only when the account has no name of its own', () => {
  for (const unnamed of ['', '  ', 'jonesy.test', 'Jonesy.test', did]) assert.equal(artistName(by(unnamed, 'Olēka')), 'Olēka');
  assert.equal(artistName(by('handle.invalid', 'Olēka', 'handle.invalid')), 'Olēka');
  assert.equal(artistName(by('jonesy.test', null)), 'jonesy.test');
  assert.equal(artistName(by('', ' ', '')), 'unknown artist', 'an account id is never shown as a name');
});

test('what leaves plyr.fm carries the current name too', () => {
  const track = by('Jonesy', 'Olēka');
  assert.equal(downloadFilename(track, 'audio/mpeg'), 'Jonesy - Merch.mp3');
  const play = tealPlay(track, { trackId: track.id, occurrenceId: '00000000-0000-4000-8000-000000000001', startedAtMs: Date.parse('2026-12-01T00:00:00Z') }, Date.parse('2026-12-01T00:00:00Z'), 'https://plyr.fm/track/1');
  assert.equal(play?.record.artists[0].artistName, 'Jonesy');
});
