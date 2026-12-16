import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { useAudioPlayerStatus } from 'expo-audio';
import type { Track } from '@plyr/next-core/api';
import { playState, pressPlay, showsPause, tracksContext, type PlayContext } from '@plyr/next-core/play-context';
import type { JamIntent, PersonalDevice } from '@plyr/next-core/jam-connection';
import type { RadioStation } from '@plyr/next-core/radio';
import type { ActiveJam } from '@plyr/next-core/jam-playback';
import { listenBlock } from '@plyr/next-core/listen-blocked';
import { feedPlayingLevels } from './playing-levels';

/** What a failed play says, wherever it shows: the reason when a sign-in or access rule explains it. */
export function playbackProblem(error: string | null | undefined) {
  return error ? listenBlock(error) ? error : 'couldn’t play this track' : null;
}

export interface Playback {
  /** Set while a radio station is the output: there is nothing to seek, skip or queue. */
  live?: { station: RadioStation };
  forgetPrivateTrack: (uri: string) => void;
  privatePlayback: boolean;
  jam?: ActiveJam;
  canSeek: boolean;
  seekPreview?: number;
  joinJam(input: { host: string; key: string; admit: () => Promise<{ ticket: string; websocketUrl: string }> }): void;
  jamCommand(intent: JamIntent): boolean;
  leaveJam(restore?: boolean): void;
  play(track: Track, collection?: Track[], label?: string): void;
  tail?: import('@plyr/next-core/queue-state').QueueTail;
  outputElsewhere: boolean;
  /** The other open device that holds the sound, playing or paused. */
  elsewhere?: { clientId: string; label: string; playing: boolean };
  /** Every open plyr.fm on this account, this one included, for "play on". */
  devices: PersonalDevice[];
  clientId: string;
  /** The open device that makes the sound, this one included. */
  holder?: string;
  /** What play buttons show: sound here, or sound on the device that holds it. */
  playingAnywhere: boolean;
  /** Bring the sound to this device. */
  listenHere(): void;
  /** Send the sound to another open device. */
  playOn(clientId: string): void;
  deviceQueue: boolean;
  queueError?: string;
  keepPlaying: boolean;
  setKeepPlaying(value: boolean): void;
  queue: Track[];
  current?: Track;
  index: number;
  loading: boolean;
  /** the track's audio is still being copied to the streaming origin */
  preparing: boolean;
  error: string | null;
  status: ReturnType<typeof useAudioPlayerStatus>;
  repeat: 'off' | 'all' | 'one';
  setRepeat(value: Playback['repeat']): void;
  toggle(): void;
  setPlaying(playing: boolean): void;
  isPlaying(): boolean;
  pauseLocal(): void;
  /** The sleep timer's "end of this track": when that track finishes, pause instead of moving on. Queue output only. */
  pauseAtEnd?: (trackId: string | null) => void;
  next(): Promise<void>;
  previous(): void;
  seek(seconds: number): void;
  skip(seconds: number): void;
  jump(index: number): void;
  /** quiet: the caller already shows the track as added, so skip the toast */
  enqueue(track: Track, quiet?: boolean): void;
  /** Adds every public track, in order, under one toast that names the collection. */
  enqueueAll(tracks: Track[], label: string): void;
  /** Puts the track right after the one playing, ahead of other picks. */
  playNext(track: Track): void;
  remove(index: number): void;
  move(from: number, to: number): void;
  clear(): void;
  shuffle(): void;
}

const PlaybackContext = createContext<Playback | null>(null);
const TrackPlaybackContext = createContext<{
  current: Track | undefined;
  playing: boolean;
  starting: boolean;
  station: string | undefined;
  inJam: boolean;
  problem: string | null;
  setPlaying: Playback['setPlaying'];
} | null>(null);

export function PlaybackScope({ value, children }: { value: Playback; children: ReactNode }) {
  const { current, playingAnywhere: playing, loading: starting } = value;
  const station = value.live?.station.slug;
  const inJam = !!value.jam;
  const problem = playbackProblem(value.error ?? value.status.error);
  const latestSetPlaying = useRef(value.setPlaying);
  useLayoutEffect(() => { latestSetPlaying.current = value.setPlaying; }, [value.setPlaying]);
  const setPlaying = useCallback((playing: boolean) => latestSetPlaying.current(playing), []);
  const trackPlayback = useMemo(() => ({ current, playing, starting, station, inJam, problem, setPlaying }), [current, playing, starting, station, inJam, problem, setPlaying]);
  const audible = !!playing && !station && !value.outputElsewhere;
  useEffect(() => feedPlayingLevels(current?.record.uri, value.status.currentTime, audible), [current, value.status.currentTime, audible]);
  return <PlaybackContext.Provider value={value}>
    <TrackPlaybackContext.Provider value={trackPlayback}>{children}</TrackPlaybackContext.Provider>
  </PlaybackContext.Provider>;
}

export function useTrackPlaybackState() {
  const value = useContext(TrackPlaybackContext);
  if (!value) throw new Error('playback provider is missing');
  return value;
}

/** Every play affordance goes through here: the context on air pauses or resumes, anything else starts. */
export function usePlayContext(context: PlayContext) {
  const player = useTrackPlaybackState();
  const state = playState(context, player);
  const pause = showsPause(state);
  return {
    state,
    /** show pause: this context is playing, or its start is in flight */
    pause,
    press: (start: () => void) => pressPlay(state, { toggle: () => player.setPlaying(!pause), start }),
  };
}

export function useTrackPlayback(track: Track) {
  const { state, pause, press } = usePlayContext(tracksContext([track]));
  const { problem } = useTrackPlaybackState();
  // a failed play shows its reason on the row that was pressed, not only in the player bar
  return { current: state !== 'idle', playing: pause, toggle: press, problem: state !== 'idle' ? problem : null };
}

export function usePlayback(): Playback {
  const value = useContext(PlaybackContext);
  if (!value) throw new Error('playback provider is missing');
  return value;
}
