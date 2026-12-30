import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { useAudioPlayerStatus } from 'expo-audio';
import type { Track } from '@plyr/next-core/api';
import { playState, pressDoes, pressPlay, showsPause, tracksContext, type PlayContext } from '@plyr/next-core/play-context';
import type { AccountJam, JamIntent, PersonalDevice } from '@plyr/next-core/jam-connection';
import type { QueueChunk } from '@plyr/next-core/queue-state';
import type { RadioStation } from '@plyr/next-core/radio';
import type { ActiveJam, createJamPlayback } from '@plyr/next-core/jam-playback';
import { feedPlayingLevels } from './playing-levels';
import { createSettler, createStableActions, createStore, type Store } from './playback-settle';

type AudioStatus = ReturnType<typeof useAudioPlayerStatus>;

export interface Playback {
  /** Set while a radio station is the output: there is nothing to seek, skip or queue. */
  live?: { station: RadioStation };
  forgetPrivateTrack: (uri: string) => void;
  privatePlayback: boolean;
  jam?: ActiveJam;
  /** The jam this account is in on another device, or was in here before the app closed. */
  jamElsewhere?: AccountJam;
  /** Stops offering that jam, and leaves it for good when none of the account's devices has it open. */
  waveOffJam(): void;
  canSeek: boolean;
  seekPreview?: number;
  joinJam(input: Parameters<ReturnType<typeof createJamPlayback>['join']>[0]): void;
  jamCommand(intent: JamIntent): boolean;
  leaveJam(restore?: boolean): void;
  play(track: Track, collection?: Track[], label?: string): void;
  /** What is still to come on the account's queue, in the pieces it arrived in. Unset in a jam and for a queue that stays on this device. */
  chunks?: QueueChunk[];
  canShuffle: boolean;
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
  /** The play position ticks in `usePlaybackTime`, so a status update doesn't re-render every screen. */
  status: Omit<AudioStatus, 'currentTime'>;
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
  /** In a jam: puts the songs in line for everyone, says so, and offers to skip to them. */
  addToJam(tracks: Track[]): void;
  /** Adds every public track, in order, under one toast that names the collection. */
  enqueueAll(tracks: Track[], label: string): void;
  /** Puts the track right after the one playing, ahead of other picks. */
  playNext(track: Track): void;
  remove(index: number): void;
  move(from: number, to: number): void;
  /** Clears all that's to come, in a jam or a queue that stays on this device. */
  clear(): void;
  /** Clears one piece of the account's queue, with a way back. */
  clearChunk(chunk: QueueChunk): void;
  shuffle(): void;
}

/** What a player hands its scope: the full status, position included. */
export type PlaybackSource = Omit<Playback, 'status'> & { status: AudioStatus };

/** The player's own button shows and does pause from the press on, sound or not yet: a second press stops it. */
export const playerShowsPause = (player: Pick<Playback, 'playingAnywhere' | 'loading'>) => player.playingAnywhere || player.loading;

const PlaybackContext = createContext<Playback | null>(null);
const ClockContext = createContext<Store<number> | null>(null);
interface TrackPlayback {
  current: Track | undefined;
  playing: boolean;
  starting: boolean;
  station: string | undefined;
  inJam: boolean;
  jamNext?: ReadonlySet<string>;
  setPlaying: Playback['setPlaying'];
}
/** What is on air, as a store. Opened screens stay mounted, so a value in a context would redraw all of them on every
 * song change; from the store, only the rows and buttons whose own state changes do. */
const TrackPlaybackContext = createContext<Store<TrackPlayback> | null>(null);

const actionNames = ['play', 'addToJam', 'enqueue', 'enqueueAll', 'playNext', 'forgetPrivateTrack', 'setPlaying'] as const;
type PlaybackActions = Pick<Playback, typeof actionNames[number]>;
const ActionsContext = createContext<PlaybackActions | null>(null);

export function PlaybackScope({ value, children }: { value: PlaybackSource; children: ReactNode }) {
  const { status: { currentTime, ...status }, ...rest } = value;
  const latest = useRef(value);
  latest.current = value;
  const [held] = useState(() => ({ settle: createSettler<Playback>(), action: createStableActions(() => latest.current), clock: createStore(currentTime) }));
  const settled = held.settle({ ...rest, status });
  const playback = useMemo(() => Object.fromEntries(Object.entries(settled).map(([key, field]) =>
    [key, typeof field === 'function' ? held.action(key) : field])) as unknown as Playback, [settled, held]);
  useLayoutEffect(() => held.clock.set(currentTime), [held, currentTime]);
  const { current, playingAnywhere: playing, loading: starting, setPlaying } = playback;
  const station = playback.live?.station.slug;
  const inJam = !!playback.jam;
  const { queue, index } = playback;
  const jamNext = useMemo(() => inJam ? new Set(queue.slice(index + 1).map(track => track.record.uri)) : undefined, [inJam, queue, index]);
  const trackPlayback = useMemo(() => ({ current, playing, starting, station, inJam, jamNext, setPlaying }), [current, playing, starting, station, inJam, jamNext, setPlaying]);
  const [onAir] = useState(() => createStore<TrackPlayback>(trackPlayback));
  useLayoutEffect(() => onAir.set(trackPlayback), [onAir, trackPlayback]);
  const [actions] = useState(() => Object.fromEntries(actionNames.map(name => [name, held.action(name)])) as unknown as PlaybackActions);
  const audible = !!playing && !station && !playback.outputElsewhere;
  useEffect(() => feedPlayingLevels(current?.record.uri, currentTime, audible), [current, currentTime, audible]);
  return <PlaybackContext.Provider value={playback}>
    <ClockContext.Provider value={held.clock}>
      <ActionsContext.Provider value={actions}>
        <TrackPlaybackContext.Provider value={onAir}>{children}</TrackPlaybackContext.Provider>
      </ActionsContext.Provider>
    </ClockContext.Provider>
  </PlaybackContext.Provider>;
}

/** The position store itself, for reading the time once when something happens rather than re-rendering with it. */
export function usePlaybackClock() {
  const clock = useContext(ClockContext);
  if (!clock) throw new Error('playback provider is missing');
  return clock;
}

const still = () => () => {};
const zero = () => 0;

/** The play position in seconds. Read it in the component that shows it: it updates four times a second. Pass `false` while
 * the component isn't showing the track on air, and it holds at 0 without re-rendering. */
export function usePlaybackTime(follow = true) {
  const clock = usePlaybackClock();
  return useSyncExternalStore(follow ? clock.subscribe : still, follow ? clock.get : zero);
}

function useOnAir() {
  const store = useContext(TrackPlaybackContext);
  if (!store) throw new Error('playback provider is missing');
  return store;
}

/** All of what is on air. It redraws on every song change: a row or a play button wants `usePlayContext`. */
export function useTrackPlaybackState() {
  const onAir = useOnAir();
  return useSyncExternalStore(onAir.subscribe, onAir.get);
}

/** Starting and queueing, for a component that shows nothing about playback: it never redraws for it. */
export function usePlaybackActions(): PlaybackActions {
  const value = useContext(ActionsContext);
  if (!value) throw new Error('playback provider is missing');
  return value;
}

/** Every play affordance goes through here: the context on air pauses or resumes, anything else starts, or joins the line in a jam. */
export function usePlayContext(context: PlayContext) {
  const onAir = useOnAir();
  const { setPlaying, addToJam } = usePlaybackActions();
  const state = useSyncExternalStore(onAir.subscribe, () => playState(context, onAir.get()));
  const does = useSyncExternalStore(onAir.subscribe, () => pressDoes(context, onAir.get()));
  const pause = showsPause(state);
  return {
    state,
    /** what a press does, so what the button shows */
    does,
    /** show pause: this context is playing, or its start is in flight */
    pause,
    press: (start: () => void) => {
      const tracks = context.kind === 'station' ? [] : context.tracks ?? [];
      // `start` puts the one track of a row in line itself; a list's button adds the whole list
      if ((does === 'add' || does === 'added') && tracks.length > 1) addToJam(tracks as readonly Track[] as Track[]);
      else pressPlay(state, { toggle: () => setPlaying(!pause), start });
    },
  };
}

/** Whether what plays is a jam's: a list then has one button, which adds it, and no shuffle. */
export function useInJam() {
  const onAir = useOnAir();
  return useSyncExternalStore(onAir.subscribe, () => onAir.get().inJam);
}

export function useTrackPlayback(track: Track) {
  const { state, does, pause, press } = usePlayContext(tracksContext([track]));
  return { current: state !== 'idle', playing: pause, does, toggle: press };
}

export function usePlayback(): Playback {
  const value = useContext(PlaybackContext);
  if (!value) throw new Error('playback provider is missing');
  return value;
}
