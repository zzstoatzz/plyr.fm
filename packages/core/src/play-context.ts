import type { Track } from './api.ts';
import { canToggleTrack } from './track-revision.ts';

type TrackRef = { record: Pick<Track['record'], 'uri' | 'cid'> };

/** What a play button starts: some tracks (one track, an album, a playlist, a shelf), everything by an artist, or a live station. */
export type PlayContext =
  | { kind: 'tracks'; tracks: readonly TrackRef[] }
  | { kind: 'artist'; did: string; /** what pressing it starts */ tracks?: readonly TrackRef[] }
  | { kind: 'station'; slug: string };

export interface PlayerNow {
  current?: (TrackRef & { artist?: { did: string } }) | null;
  /** the live station on air, when radio is the output */
  station?: string | null;
  inJam?: boolean;
  /** what's still to come in the jam, by record address */
  jamNext?: ReadonlySet<string>;
  /** audio is coming out of this device */
  playing: boolean;
  /** a start is in flight: loading, buffering, or waiting on the queue */
  starting?: boolean;
}

/** `starting` and `playing` both read as pause: the press already took, so a second one stops it. */
export type PlayState = 'idle' | 'paused' | 'starting' | 'playing';

export function holdsCurrent(context: PlayContext, now: PlayerNow): boolean {
  if (context.kind === 'station') return !!now.station && now.station === context.slug;
  const current = now.current;
  if (!current || now.station) return false;
  if (context.kind === 'artist') return current.artist?.did === context.did;
  return context.tracks.some(track => canToggleTrack(current, track));
}

export function playState(context: PlayContext, now: PlayerNow): PlayState {
  if (!holdsCurrent(context, now)) return 'idle';
  if (now.playing) return 'playing';
  return now.starting ? 'starting' : 'paused';
}

export const showsPause = (state: PlayState) => state === 'playing' || state === 'starting';

/** What a play button does when it's pressed, which is what it shows. In a jam a song that isn't on is added to everyone's queue, never played over it. */
export type PressDoes = 'play' | 'pause' | 'add' | 'added';

export function pressDoes(context: PlayContext, now: PlayerNow): PressDoes {
  const state = playState(context, now);
  if (showsPause(state)) return 'pause';
  if (!now.inJam || state !== 'idle' || context.kind === 'station') return 'play';
  return context.tracks?.length && context.tracks.every(track => now.jamNext?.has(track.record.uri)) ? 'added' : 'add';
}

/** The button's name for someone who can't see it. */
export const pressLabel = (does: PressDoes, name: string) => ({ play: `Play ${name}`, pause: `Pause ${name}`, add: `Add ${name} to the jam`, added: `${name} is up next in the jam` })[does];

/** One press: a context that already holds the player toggles it; any other context starts. */
export function pressPlay(state: PlayState, actions: { toggle: () => void; start: () => void }) {
  if (state === 'idle') actions.start();
  else actions.toggle();
}

export const tracksContext = (tracks: readonly TrackRef[]): PlayContext => ({ kind: 'tracks', tracks });
export const artistContext = (did: string, tracks?: readonly TrackRef[]): PlayContext => ({ kind: 'artist', did, tracks });
export const stationContext = (slug: string): PlayContext => ({ kind: 'station', slug });
