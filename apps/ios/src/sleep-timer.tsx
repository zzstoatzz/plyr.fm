import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { isBroadcast } from '@plyr/next-core/radio';
import { SLEEP_OFF, setSleepTimer, sleepDue, sleepLabel, sleepRemaining, type SleepTimer } from '@plyr/next-core/sleep-timer';
import { ActionRow } from './ActionRow';
import { useAppearance } from './appearance';
import { Moon, Timer, X } from './icons';
import { usePlayback, usePlaybackTime } from './playback';
import { Sheet, type Anchor } from './Sheet';
import { SleepSlider } from './SleepSlider';
import { Text } from './Text';

let timer: SleepTimer = SLEEP_OFF;
const listeners = new Set<() => void>();
function setTimer(next: SleepTimer) {
  timer = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const useSleepTimer = () => useSyncExternalStore(subscribe, () => timer);

/**
 * Mounted once, under the player the listener hears (queue or radio). It checks on every playback tick, which keeps
 * coming on a locked phone, and on a timeout and a return to the app for when nothing ticks. The queue pauses itself
 * at a track's end; radio is paused just before it.
 */
export function SleepTimerHost() {
  const player = usePlayback();
  const time = usePlaybackTime();
  const current = useSleepTimer();
  const latest = useRef({ player, time });
  latest.current = { player, time };
  const seen = useRef<{ trackId?: string; time: number }>({ time: 0 });
  // a jam plays for everyone in it, and a queue playing on another device isn't this phone's to pause
  const shared = !!player.jam || player.outputElsewhere;
  const check = () => {
    const { player: playback, time: currentTime } = latest.current;
    if (playback.jam || playback.outputElsewhere) { if (timer.kind !== 'off') setTimer(SLEEP_OFF); return; }
    const trackId = playback.current?.id, { duration, playing } = playback.status;
    const previousTime = seen.current.trackId === trackId ? seen.current.time : undefined;
    seen.current = { trackId, time: currentTime };
    // the queue never moves on by itself while this is set, so a new track is one the listener picked: it's now the one to end on
    if (timer.kind === 'track' && playback.pauseAtEnd && trackId && trackId !== timer.trackId) { setTimer({ kind: 'track', trackId }); return; }
    if (!sleepDue(timer, { now: Date.now(), trackId, currentTime, duration, playing, previousTime, endHandled: !!playback.pauseAtEnd })) return;
    // stays armed until playback has actually stopped: a pause sent while the next track loads can be overtaken by it
    if (playing || playback.loading) playback.setPlaying(false);
    else setTimer(SLEEP_OFF);
  };
  useEffect(check, [player.current?.id, time, player.status.duration, player.status.playing, player.loading, shared]);
  useEffect(() => {
    if (current.kind === 'off') return;
    const pauseAtEnd = current.kind === 'track' ? latest.current.player.pauseAtEnd : undefined;
    if (current.kind === 'track') pauseAtEnd?.(current.trackId);
    const wait = current.kind === 'at' ? setTimeout(check, Math.max(0, current.deadline - Date.now()) + 50) : undefined;
    const back = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => { pauseAtEnd?.(null); clearTimeout(wait); back.remove(); };
  }, [current]);
  return null;
}

/** The timer is offered wherever this phone's own output is playing: not in a jam, not for a queue on another device. */
export function useSleepTimerOffered() {
  const player = usePlayback();
  return !player.jam && !player.outputElsewhere;
}

function useMinuteTicks(current: SleepTimer) {
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (current.kind !== 'at') return;
    const tick = setInterval(refresh, 15_000);
    return () => clearInterval(tick);
  }, [current]);
}

/** The track menu's first row: names the timer's state and opens the choices. */
export function SleepTimerRow({ onPress }: { onPress: () => void }) {
  const current = useSleepTimer();
  useMinuteTicks(current);
  const remaining = sleepRemaining(current, Date.now());
  const label = current.kind === 'off' ? 'sleep timer' : `sleep timer · ${remaining ?? 'end of this track'}`;
  return <ActionRow icon={Moon} label={label} onPress={onPress} />;
}

/** Picks how long to play for, or the end of this track, and a way to turn it off while one runs. */
export function SleepTimerChoices({ track, done }: { track: Track; done: () => void }) {
  const player = usePlayback();
  const current = useSleepTimer();
  const trackEnds = !isBroadcast(track) && (player.status.duration || track.metadata.duration_seconds || 0) > 0;
  // sheet rows sit flush, like the menu's
  return <View style={styles.rows}>
    <SleepSlider initial={current.kind === 'at' ? Math.round((current.deadline - Date.now()) / 60_000) : 30}
      onPick={minutes => { setTimer(setSleepTimer(minutes, Date.now(), track.id)); done(); }} />
    {trackEnds && <ActionRow icon={Timer} label="pause at the end of this track" onPress={() => { setTimer(setSleepTimer('track', Date.now(), track.id)); done(); }} />}
    {current.kind !== 'off' && <ActionRow icon={X} label="turn off sleep timer" onPress={() => { setTimer(SLEEP_OFF); done(); }} />}
  </View>;
}

/** Shows only while a timer runs: the minutes left (just the moon for the end of a track), opening the choices. */
export function SleepTimerChip({ track }: { track: Track }) {
  const theme = useAppearance();
  const current = useSleepTimer();
  const offered = useSleepTimerOffered();
  const [open, setOpen] = useState<Anchor>();
  const chip = useRef<ViewInstance>(null);
  useMinuteTicks(current);
  if (current.kind === 'off' || !offered) return null;
  const now = Date.now();
  const remaining = sleepRemaining(current, now);
  const close = () => setOpen(undefined);
  return <View ref={chip}>
    <Pressable testID="sleep-timer" accessibilityRole="button" accessibilityLabel={sleepLabel(current, now)}
      onPress={() => chip.current?.measureInWindow((x, y, width, height) => setOpen({ x, y, width, height }))} style={styles.target}>
      <View style={[styles.chip, { backgroundColor: theme.accent + '29' }]}>
        <Moon size={15 * theme.scale} color={theme.accent} weight="fill" />
        {remaining && <Text style={[styles.remaining, { color: theme.accent, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }]}>{remaining}</Text>}
      </View>
    </Pressable>
    {open && <Sheet title="sleep timer" anchor={open} close={close}><SleepTimerChoices track={track} done={close} /></Sheet>}
  </View>;
}

const styles = StyleSheet.create({
  rows: { gap: 0 },
  target: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, minWidth: 30, borderRadius: 15, paddingHorizontal: 9, justifyContent: 'center' },
  remaining: { fontWeight: '700', fontVariant: ['tabular-nums'] },
});
