import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { ApiError, type PlaybackProblemReport, type Track } from '@plyr/next-core/api';
import { playbackEvents, playbackTrail, recordPlayback, unnamed, urlHost, withoutAddresses } from '@plyr/next-core/playback-diagnostics';
import { api } from './api-client';
import { isPrivateTrack } from '@plyr/next-core/track-access';
import { listenBlock } from '@plyr/next-core/listen-blocked';
import { KeptProblems } from './kept-problems';
import { deviceStore } from './storage';
import { describeStall, StallWatch } from './stall-watch';

export const STILL_PREPARING = 'this track is still being prepared. try again in a moment.';

const kept = new KeptProblems(deviceStore, (uri, problem) => api.sendPlaybackProblem(uri, uri ? problem : { ...problem, onlyYou: true }),
  error => error instanceof ApiError && error.status < 500 && error.status !== 429);
/** Reports that never arrived, sent again: at launch, when the app is left or reopened, and once a song plays again. */
export const sendKeptProblems = () => { void kept.flush().catch(() => {}); };

/** Sends a failed play, with the device's recent playback events, to the appview's logs. An only-you track's report names neither the track nor its server. */
export function reportPlaybackProblem(track: Track, stage: PlaybackProblemReport['stage'], error: string, audio: { url?: string | null; media?: string | null } = {}) {
  const onlyYou = isPrivateTrack(track), events = playbackEvents();
  void kept.report(onlyYou ? null : track.record.uri, {
    stage,
    error: onlyYou ? withoutAddresses(error) : error,
    host: onlyYou ? null : urlHost(audio.url),
    media: audio.media ?? null,
    platform: `${Platform.OS} ${Platform.Version}`,
    version: Constants.expoConfig?.version ?? 'unknown',
    build: Updates.updateId ?? 'embedded',
    trail: playbackTrail(onlyYou ? unnamed(events) : events),
  }).catch(() => {});
}

/** A bought track should start as fast as a public one: a slow start reports its trail (each step's elapsedMs). */
export function reportSlowGatedStart(track: Track, startedAt: number, audio: { url?: string | null; media?: string | null }) {
  const ms = Date.now() - startedAt;
  if (ms > 1200) reportPlaybackProblem(track, 'startup', `slow gated start ${ms}ms`, audio);
}

/**
 * Reports each failure the listener sees once per attempt, whichever path gave up: audio that never started, a seek,
 * or the account queue (load and player errors report where they happen). Access refusals and a track still being
 * prepared stay on the device.
 */
export class FailureReports {
  private readonly sent = new Set<string>();
  private last: { track?: Track; url?: string | null; media?: string | null } = {};

  /** The audio the latest public load resolved, so a later failure on that track names its host and media. */
  audio(track: Track, audio: { url?: string | null; media?: string | null }) { this.last = { track, ...audio }; }

  report(track: Track | undefined, stage: 'startup' | 'seek' | 'queue', message: string, attempt: number) {
    if (!track || listenBlock(message) || message === STILL_PREPARING) return;
    const key = `${attempt}/${track.id}/${stage}/${message}`;
    if (this.sent.has(key)) return;
    this.sent.add(key);
    recordPlayback('failure shown', { stage, error: message });
    reportPlaybackProblem(track, stage, message, this.last.track?.id === track.id ? this.last : {});
  }
}

/** While a public track is on air, a JS thread too busy to answer taps is reported once it answers again, with the trail. */
export function useStallReports(current: Track | undefined, playing: boolean) {
  const track = useRef({ current, playing });
  track.current = { current, playing };
  useEffect(() => {
    const watch = new StallWatch();
    let steady = AppState.currentState === 'active';
    const change = AppState.addEventListener('change', () => { steady = false; });
    const timer = setInterval(() => {
      const active = AppState.currentState === 'active';
      const stall = watch.tick(Date.now(), active && steady);
      steady = active;
      if (!stall) return;
      const message = describeStall(stall);
      recordPlayback('app stalled', { busyMs: stall.busyMs, longestMs: stall.longestMs });
      console.warn('[playback] app stalled', message);
      const { current: on, playing: audible } = track.current;
      if (!__DEV__ && audible && on && !isPrivateTrack(on)) reportPlaybackProblem(on, 'stall', message);
    }, StallWatch.tickMs);
    return () => { clearInterval(timer); change.remove(); };
  }, []);
}
