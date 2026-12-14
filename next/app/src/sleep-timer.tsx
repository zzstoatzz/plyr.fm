import { useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { isBroadcast } from '@plyr/next-core/radio';
import { SLEEP_OFF, setSleepTimer, sleepChoices, sleepDue, sleepLabel, sleepRemaining, type SleepTimer } from '@plyr/next-core/sleep-timer';
import { ActionRow } from './ActionRow';
import { useAppearance } from './appearance';
import { Moon, Timer, X } from './icons';
import { usePlayback } from './playback';
import { Sheet, type Anchor } from './Sheet';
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
  const current = useSleepTimer();
  const latest = useRef(player);
  latest.current = player;
  const seen = useRef<{ trackId?: string; time: number }>({ time: 0 });
  // a jam plays for everyone in it, and a queue playing on another device isn't this phone's to pause
  const shared = !!player.jam || player.outputElsewhere;
  const check = () => {
    const playback = latest.current;
    if (playback.jam || playback.outputElsewhere) { if (timer.kind !== 'off') setTimer(SLEEP_OFF); return; }
    const trackId = playback.current?.id, { currentTime, duration, playing } = playback.status;
    const previousTime = seen.current.trackId === trackId ? seen.current.time : undefined;
    seen.current = { trackId, time: currentTime };
    // the queue never moves on by itself while this is set, so a new track is one the listener picked: it's now the one to end on
    if (timer.kind === 'track' && playback.pauseAtEnd && trackId && trackId !== timer.trackId) { setTimer({ kind: 'track', trackId }); return; }
    if (!sleepDue(timer, { now: Date.now(), trackId, currentTime, duration, playing, previousTime, endHandled: !!playback.pauseAtEnd })) return;
    // stays armed until playback has actually stopped: a pause sent while the next track loads can be overtaken by it
    if (playing || playback.loading) playback.setPlaying(false);
    else setTimer(SLEEP_OFF);
  };
  useEffect(check, [player.current?.id, player.status.currentTime, player.status.duration, player.status.playing, player.loading, shared]);
  useEffect(() => {
    if (current.kind === 'off') return;
    const pauseAtEnd = current.kind === 'track' ? latest.current.pauseAtEnd : undefined;
    if (current.kind === 'track') pauseAtEnd?.(current.trackId);
    const wait = current.kind === 'at' ? setTimeout(check, Math.max(0, current.deadline - Date.now()) + 50) : undefined;
    const back = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => { pauseAtEnd?.(null); clearTimeout(wait); back.remove(); };
  }, [current]);
  return null;
}

/** Off until the listener picks a time; then it shows what's left and pauses playback once. */
export function SleepTimerButton({ track }: { track: Track }) {
  const theme = useAppearance();
  const player = usePlayback();
  const current = useSleepTimer();
  const [open, setOpen] = useState<Anchor>();
  const button = useRef<ViewInstance>(null);
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (current.kind !== 'at') return;
    const tick = setInterval(refresh, 15_000);
    return () => clearInterval(tick);
  }, [current]);
  if (player.jam || player.outputElsewhere) return null;
  const now = Date.now();
  const on = current.kind !== 'off';
  const remaining = sleepRemaining(current, now);
  const tint = on ? theme.accent : theme.muted;
  const trackEnds = !isBroadcast(track) && (player.status.duration || track.metadata.duration_seconds || 0) > 0;
  const close = () => setOpen(undefined);
  return <View ref={button}>
    <Pressable testID="sleep-timer" accessibilityRole="button" accessibilityLabel={sleepLabel(current, now)}
      onPress={() => button.current?.measureInWindow((x, y, width, height) => setOpen({ x, y, width, height }))} style={styles.button}>
      {({ hovered }: { pressed: boolean; hovered?: boolean }) => <>
        <Moon size={22} color={on || !hovered ? tint : theme.text} weight={on ? 'fill' : undefined} />
        {remaining && <Text style={[styles.remaining, { color: tint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }]}>{remaining}</Text>}
      </>}
    </Pressable>
    {open && <Sheet title="sleep timer" anchor={open} close={close}>
      {sleepChoices.filter(choice => choice.minutes !== 'track' || trackEnds).map(choice => <ActionRow key={choice.label} icon={Timer}
        label={choice.minutes === 'track' ? 'pause at the end of this track' : `pause in ${choice.label}`}
        onPress={() => { setTimer(setSleepTimer(choice, Date.now(), track.id)); close(); }} />)}
      {on && <ActionRow icon={X} label="turn off sleep timer" onPress={() => { setTimer(SLEEP_OFF); close(); }} />}
    </Sheet>}
  </View>;
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, minWidth: 44, paddingHorizontal: 10, justifyContent: 'center' },
  remaining: { fontVariant: ['tabular-nums'] },
});
