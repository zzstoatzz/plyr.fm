import { useEffect, useReducer, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Reanimated, { cancelAnimation, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import Svg, { Circle, ClipPath, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { scheduleOnRN } from 'react-native-worklets';
import { SLEEP_MAX, SLEEP_MIN, dragSleep, moonPath, sleepMarks, sleepMinutesAt, sleepPosition, sleepWords } from '@plyr/next-core/sleep-slider';
import { useAppearance } from './appearance';
import { useAdjustable } from './behaviors/use-adjustable';
import { Action } from './controls';
import { Minus, Plus, type Icon } from './icons';
import { uiSpring } from './motion-ui';
import { Text } from './Text';

const HEIGHT = 60;
const MOON = 50;
/** the thumb's middle stops this far from either end */
const PAD = HEIGHT / 2;
/** a touch this close to the thumb's middle takes hold of it where it is */
const GRAB = 36;
/** taps closer together than this blur into a buzz */
const TICK_MS = 40;
const snap = uiSpring('snap');
const stars = Array.from({ length: 46 }, (_, index) => ({ x: (index * 0.7548 + 0.03) % 1, y: 6 + ((index * index * 0.5698) % 1) * 48, r: 0.6 + (index % 4) * 0.35, opacity: 0.35 + (index % 3) * 0.25 }));

const tap = (style: Haptics.ImpactFeedbackStyle) => void Haptics.impactAsync(style).catch(() => {});

/** Any minute from 5 minutes to 6 hours: a quick drag sweeps the moon along, a slow one counts single minutes. */
export function SleepSlider({ initial, onPick }: { initial: number; onPick: (minutes: number) => void }) {
  const theme = useAppearance();
  const [minutes, setMinutes] = useState(() => Math.max(SLEEP_MIN, Math.min(SLEEP_MAX, initial)));
  const [width, setWidth] = useState(0);
  const [, tellTime] = useReducer((count: number) => count + 1, 0);
  useEffect(() => { const tick = setInterval(tellTime, 5_000); return () => clearInterval(tick); }, []);
  const span = Math.max(0, width - PAD * 2);
  const still = theme.reduceMotion;

  const exact = useSharedValue(minutes);
  const held = useSharedValue(0);
  const grab = useSharedValue(0);
  const last = useSharedValue(0);
  /** the finger came down away from the moon, which joins it on the first move */
  const away = useSharedValue(false);
  const dragged = useSharedValue(false);

  const ticked = useRef(0);
  const show = (next: number, felt: boolean) => {
    setMinutes(next);
    if (!felt) return;
    if (next === SLEEP_MIN || next === SLEEP_MAX) tap(Haptics.ImpactFeedbackStyle.Medium);
    else if (Date.now() - ticked.current >= TICK_MS) { ticked.current = Date.now(); void Haptics.selectionAsync().catch(() => {}); }
  };
  useAnimatedReaction(() => Math.round(exact.value), (next, before) => {
    if (before !== null && next !== before) scheduleOnRN(show, next, dragged.value);
  });

  const set = (next: number) => { cancelAnimation(exact); exact.value = Math.max(SLEEP_MIN, Math.min(SLEEP_MAX, next)); };
  const glide = (next: number) => { tap(Haptics.ImpactFeedbackStyle.Light); exact.value = still ? next : withTiming(next, { duration: 240 }); };
  const step = (by: number) => { void Haptics.selectionAsync().catch(() => {}); set(Math.round(exact.value) + by); };

  const pan = usePanGesture({
    minDistance: 0,
    onBegin: event => {
      'worklet';
      const x = event.x - PAD, off = x - sleepPosition(exact.value) * span;
      away.value = Math.abs(off) >= GRAB;
      grab.value = away.value ? 0 : off;
      last.value = x;
      dragged.value = false;
      held.value = still ? 1 : withSpring(1, snap);
    },
    onUpdate: event => {
      'worklet';
      const x = event.x - PAD, dx = x - last.value;
      if (!dragged.value) {
        if (Math.abs(dx) < 4) return;
        dragged.value = true;
        cancelAnimation(exact);
      }
      last.value = x;
      if (away.value) { away.value = false; exact.value = sleepMinutesAt(x / span); return; }
      exact.value = dragSleep(exact.value, { x, dx, speed: Math.abs(event.velocityX), grab: grab.value, width: span });
    },
    onFinalize: () => {
      'worklet';
      if (dragged.value) exact.value = Math.round(exact.value);
      else if (away.value) scheduleOnRN(glide, Math.round(sleepMinutesAt(last.value / span) / 5) * 5);
      dragged.value = false;
      away.value = false;
      held.value = still ? 0 : withSpring(0, snap);
    },
  });

  const filling = useAnimatedStyle(() => ({ width: sleepPosition(exact.value) * span + HEIGHT }));
  const riding = useAnimatedStyle(() => ({ transform: [{ translateX: sleepPosition(exact.value) * span + (HEIGHT - MOON) / 2 }, { scale: 1 + 0.14 * held.value }] }));
  const adjustable = useAdjustable({ label: 'pause after', value: minutes, min: SLEEP_MIN, max: SLEEP_MAX, step: 5, text: sleepWords(minutes), onChange: set });

  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  const unit = { color: theme.muted, fontFamily: theme.fontFamily, fontSize: 20 * theme.scale, fontWeight: '400' as const };
  const lit = moonPath(minutes, 24);
  const clock = new Date(Date.now() + minutes * 60_000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  return <View style={styles.all}>
    <View style={styles.pick}>
      <Step icon={Minus} label="one minute less" disabled={minutes <= SLEEP_MIN} step={() => step(-1)} />
      <Text numberOfLines={1} adjustsFontSizeToFit accessibilityLabel={sleepWords(minutes)}
        style={{ flex: 1, textAlign: 'center', color: theme.text, fontFamily: theme.fontFamily, fontSize: 46 * theme.scale, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
        {hours > 0 && <>{hours}<Text style={unit}> hr{rest ? '  ' : ''}</Text></>}
        {(rest > 0 || !hours) && <>{rest}<Text style={unit}> min</Text></>}
      </Text>
      <Step icon={Plus} label="one minute more" disabled={minutes >= SLEEP_MAX} step={() => step(1)} />
    </View>
    {/* a sheet is its own window, and Android only follows gestures under a root of that window */}
    <GestureHandlerRootView style={styles.root}>
      <GestureDetector gesture={pan}><View {...adjustable} testID="sleep-slider" onLayout={event => setWidth(event.nativeEvent.layout.width)}
        style={[styles.track, { backgroundColor: theme.hover }]}>
        {span > 0 && <>
          <Reanimated.View style={[styles.sky, filling]}>
            <Svg width={width} height={HEIGHT}>
              <Defs><LinearGradient id="sleep-sky" x1="0" y1="0" x2="1" y2="0">
                <Stop offset="0" stopColor={theme.dark ? '#1c2a4d' : '#8fa9e0'} /><Stop offset="1" stopColor={theme.dark ? '#4a78d6' : '#244fa9'} />
              </LinearGradient></Defs>
              <Rect width={width} height={HEIGHT} fill="url(#sleep-sky)" />
              {stars.map(star => <Circle key={star.x} cx={star.x * width} cy={star.y} r={star.r} fill="#ffffff" opacity={star.opacity} />)}
            </Svg>
          </Reanimated.View>
          <Reanimated.View style={[styles.moon, riding]}>
            <Svg width={MOON} height={MOON} viewBox="-25 -25 50 50">
              <Defs><ClipPath id="sleep-moon"><Path d={lit} /></ClipPath></Defs>
              <Circle r={24} fill="#2b3245" />
              <Path d={lit} fill="#f7f1dc" />
              <G clipPath="url(#sleep-moon)" fill="#d9cfae" opacity={0.6}>
                <Circle cx={8} cy={-9} r={4} /><Circle cx={13} cy={6} r={3} /><Circle cx={1} cy={10} r={4.6} /><Circle cx={-10} cy={-5} r={3.4} />
              </G>
            </Svg>
          </Reanimated.View>
        </>}
      </View></GestureDetector>
    </GestureHandlerRootView>
    <View style={styles.marks}>
      {/* in a narrow dropdown 30m and 1h would touch */}
      {span > 0 && sleepMarks.filter(mark => span >= 220 || mark.minutes !== 60).map(mark => <Pressable key={mark.minutes} accessibilityRole="button"
        accessibilityLabel={sleepWords(mark.minutes)} onPress={() => glide(mark.minutes)} style={[styles.mark, { left: PAD + sleepPosition(mark.minutes) * span - 22 }]}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale }}>{mark.label}</Text>
      </Pressable>)}
    </View>
    <Action primary label={`pause at ${clock}`} onPress={() => onPick(minutes)} />
  </View>;
}

/** One minute at a time; holding it keeps going, faster after a while. */
function Step({ icon: Glyph, label, disabled, step }: { icon: Icon; label: string; disabled: boolean; step: () => void }) {
  const theme = useAppearance();
  const repeat = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => clearTimeout(repeat.current);
  useEffect(() => stop, []);
  const latest = useRef(step);
  latest.current = step;
  const keepGoing = (count: number) => { latest.current(); repeat.current = setTimeout(() => keepGoing(count + 1), count > 12 ? 45 : 90); };
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
    onPress={step} delayLongPress={350} onLongPress={() => keepGoing(0)} onPressOut={stop}
    style={({ pressed }) => [styles.step, { backgroundColor: pressed ? theme.line : theme.hover, opacity: disabled ? 0.35 : 1 }]}>
    <Glyph size={22} color={theme.text} weight="bold" />
  </Pressable>;
}

const styles = StyleSheet.create({
  all: { gap: 0, paddingBottom: 8 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, marginBottom: 16 },
  step: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  root: { height: HEIGHT },
  track: { height: HEIGHT, borderRadius: HEIGHT / 2 },
  sky: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: HEIGHT / 2, overflow: 'hidden' },
  moon: { position: 'absolute', left: 0, top: (HEIGHT - MOON) / 2, width: MOON, height: MOON },
  marks: { height: 44, marginBottom: 6 },
  mark: { position: 'absolute', top: 0, width: 44, height: 44, paddingTop: 6, alignItems: 'center' },
});
