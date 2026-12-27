import { memo, useCallback, useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import { useNavigationContainerRef, useSegments } from 'expo-router';
import * as Updates from 'expo-updates';
import { useFrameCallback, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { playbackEvents, tracePlayback, urlHost, watchPlayback } from '@plyr/next-core/playback-diagnostics';
import { createSpeedOutbox, sendSpeedReport, SLOW_FRAME_MS, SpeedLog, timeHosts, type SpeedReport } from '@plyr/next-core/speed-log';
import { api } from '../api-client';
import { API_URL } from '../config';
import { usePlayback } from '../playback-context';
import { readLocal, removeLocal, writeLocal } from '../storage';
import { useSpeedLogOn } from './switch';

const WAITING = 'speed-log:waiting';
const LAST_WORDS = 'speed-log:last-words';

interface Routes { routes: { state?: object }[] }
/** Screens stay in memory behind the one on show, and a long trail of them can slow the drawing thread. */
const screensIn = (state: object | undefined): number => state && 'routes' in state
  ? (state as Routes).routes.reduce((sum, route) => sum + (route.state ? screensIn(route.state) : 1), 0) : 0;

const outbox = createSpeedOutbox<SpeedReport>({ read: () => readLocal(WAITING), write: value => writeLocal(WAITING, value) }, report => sendSpeedReport(report, {
  platform: `${Platform.OS} ${Platform.Version}`, version: Constants.expoConfig?.version ?? 'unknown', build: Updates.updateId ?? 'embedded',
}, api.sendPlaybackProblem));

type SlowFrame = [ago: number, ms: number];
type Report = (at: number, slow: SlowFrame[]) => void;
const BEAT_MS = 500, CHECK_MS = 1_000;

/**
 * Times frames on the thread that draws them, which can crawl while the app's own code is idle. It renders once:
 * every render restarts the timer, and would lose the frame it was timing. It speaks up on every beat, so its silence
 * says the screen has stopped.
 */
const FrameTimer = memo(function FrameTimer({ report }: { report: Report }) {
  const slow = useSharedValue<{ end: number; ms: number }[]>([]), told = useSharedValue(0);
  useFrameCallback(({ timestamp, timeSincePreviousFrame: ms }) => {
    if (ms && ms > SLOW_FRAME_MS) slow.value = [...slow.value, { end: timestamp, ms }];
    if (timestamp - told.value < BEAT_MS) return;
    scheduleOnRN(report, Date.now(), slow.value.map(frame => [timestamp - frame.end, frame.ms]));
    if (slow.value.length) slow.value = [];
    told.value = timestamp;
  });
  return null;
});

/** Nothing below runs, and nothing is watched, unless the speed log is on. */
export function SpeedLogHost() {
  return useSpeedLogOn() ? <Watching /> : null;
}

function Watching() {
  const segments = useSegments(), playback = usePlayback();
  const latest = useRef({ segments, playback });
  latest.current = { segments, playback };
  const navigation = useNavigationContainerRef();
  const beat = useRef<Report>(() => {});

  useEffect(() => {
    const log = new SpeedLog({
      screen: () => latest.current.segments.join('/'),
      playing: () => latest.current.playback.isPlaying(),
      holding: () => `${screensIn(navigation.getRootState())} screens open`,
      events: playbackEvents,
      network: host => timeHosts({ 'audio host': host, api: urlHost(API_URL) }, (url, signal) => fetch(url, { signal })),
      send: outbox.add,
    });
    const origin = Date.now() - performance.now();
    // iOS stops the app on purpose when it's left; a stretch that spans that moment isn't a freeze
    let left = 0;
    const seen = (at: number) => AppState.currentState === 'active' && at > left;

    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        const at = origin + entry.startTime;
        if (!seen(at)) continue;
        if (entry.entryType === 'longtask') log.block(at, entry.duration); else log.tap(at, entry.duration);
      }
    });
    observer.observe({ entryTypes: ['longtask', 'event'] });
    let drew = 0, checked = Date.now();
    beat.current = (told, slow) => {
      drew = told;
      for (const [ago, ms] of slow) { const at = told - ago - ms; if (seen(at)) log.gap(at, ms); }
    };
    // a screen that has stopped can't report its slow frame until it moves again, so its silence counts as one
    const check = setInterval(() => {
      const now = Date.now(), late = now - checked > CHECK_MS * 1.5;
      checked = now;
      // busy code hears a beat late, and says so itself
      if (!late && now - drew > BEAT_MS + CHECK_MS && seen(drew)) log.gap(drew, now - drew);
    }, CHECK_MS);

    // frozen for good, the app is closed by hand and can't say so: the next launch says it instead
    const unfinished = readLocal(LAST_WORDS);
    if (unfinished) { removeLocal(LAST_WORDS); outbox.add(JSON.parse(unfinished) as SpeedReport); }
    const keep = setInterval(() => { if (AppState.currentState === 'active') writeLocal(LAST_WORDS, JSON.stringify(log.lastWords())); }, 2_000);
    const state = AppState.addEventListener('change', next => {
      if (next === 'active') void outbox.flush();
      else { left = Date.now(); removeLocal(LAST_WORDS); }
    });
    const stops = [watchPlayback(event => log.event(event)),
      () => observer.disconnect(), () => state.remove(), () => clearInterval(keep), () => clearInterval(check), () => { beat.current = () => {}; }, () => removeLocal(LAST_WORDS)];
    void outbox.flush();
    return () => { for (const stop of stops) stop(); };
  }, []);

  const { playing, reasonForWaitingToPlay: why } = playback.status;
  useEffect(() => { if (playing) tracePlayback('resumed'); }, [playing]);
  useEffect(() => { if (why) tracePlayback('player waiting', { why }); }, [why]);
  const report = useCallback<Report>((at, slow) => beat.current(at, slow), []);
  return <FrameTimer report={report} />;
}
