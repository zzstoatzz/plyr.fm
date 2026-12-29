import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Reanimated, { useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { railStops, type RailMonth } from '@plyr/next-core/catalog/wall';
import { useAppearance } from './appearance';
import { pageFrame } from './controls';
import { useAdjustable } from './behaviors/use-adjustable';
import { springTo, uiSpring } from './motion-ui';
import { HEADER_SCALE, Text } from './Text';

/** the most room one month takes; a long history squeezes to fit the screen */
const PITCH = 24;
/** touch room past the first and last month */
const END = 16;
/** the label sits this far in from the edge, clear of the thumb */
const CLEAR = 84;
/** how long the label stays after letting go, so a tap's can be read */
const LINGER = 600;
const snap = uiSpring('snap');

/** Every month since the first upload, down the page's right margin. Press or drag to jump: the page and a tick follow each month. */
export function MonthRail({ rail, current, shown, top, onJump }: {
  rail: RailMonth[]; current?: string; shown: boolean; /** where the pinned search ends */ top: number; onJump: (key: string) => void;
}) {
  const theme = useAppearance();
  const insets = useSafeAreaInsets();
  const [room, setRoom] = useState(0);
  const [held, setHeld] = useState<number>();
  const last = useRef<RailMonth>(undefined);
  const stops = useMemo(() => railStops(rail), [rail]);
  const pitch = Math.min(PITCH, Math.max(0, room - END * 2) / rail.length);
  const height = pitch * rail.length + END * 2;
  const start = (room - height) / 2;
  const count = rail.length;
  const still = theme.reduceMotion;

  const finger = useSharedValue(0);
  const hold = useSharedValue(0);
  const stop = useSharedValue(-1);
  const seen = useSharedValue(0);
  const visible = shown || held !== undefined;
  useEffect(() => { seen.value = still ? Number(visible) : springTo(Number(visible), 'snap'); }, [visible, still, seen]);

  const land = (index: number, grabbed: boolean) => {
    setHeld(index);
    void (grabbed ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light) : Haptics.selectionAsync()).catch(() => {});
    onJump(rail[index]!.key);
  };
  const release = () => setHeld(undefined);
  const follow = (y: number, grabbed: boolean) => {
    'worklet';
    finger.value = Math.max(END, Math.min(height - END, y));
    const next = stops[Math.max(0, Math.min(count - 1, Math.floor((y - END) / pitch)))]!;
    if (next === stop.value) return;
    stop.value = next;
    scheduleOnRN(land, next, grabbed);
  };
  const pan = usePanGesture({
    enabled: visible, minDistance: 0,
    onBegin: event => { 'worklet'; hold.value = still ? 1 : withSpring(1, snap); follow(event.y, true); },
    onUpdate: event => { 'worklet'; follow(event.y, false); },
    onFinalize: () => { 'worklet'; stop.value = -1; hold.value = withDelay(LINGER, still ? withTiming(0, { duration: 0 }) : withSpring(0, snap)); scheduleOnRN(release); },
  });

  const now = held === undefined ? current : rail[held]?.key;
  const busy = rail.filter(month => month.count);
  const place = Math.max(0, busy.findIndex(month => month.key === now));
  // newest month first on screen; swiping up moves to a newer month
  const adjustable = useAdjustable({ label: 'jump to a month', value: busy.length - 1 - place, min: 0, max: Math.max(0, busy.length - 1), step: 1,
    text: busy[place]?.label ?? '', onChange: value => { const month = busy[busy.length - 1 - value]; if (month) onJump(month.key); } });
  // the label keeps its words while it fades
  if (held !== undefined) last.current = rail[held];
  const month = last.current;
  const labelHeight = 72 * theme.scale;

  const fading = useAnimatedStyle(() => ({ opacity: seen.value }));
  const floating = useAnimatedStyle(() => ({
    opacity: hold.value,
    transform: [{ translateY: Math.max(0, Math.min(room - labelHeight, start + finger.value - labelHeight / 2)) }, { scale: 0.85 + 0.15 * hold.value }],
  }));

  return <Reanimated.View pointerEvents={visible ? 'box-none' : 'none'} onLayout={event => setRoom(event.nativeEvent.layout.height)}
    style={[styles.area, { top: top + 8, bottom: insets.bottom + 8 }, fading]}>
    {room > 0 && <>
      <GestureDetector gesture={pan}><View {...adjustable} accessibilityElementsHidden={!visible} style={[styles.rail, { top: start, height }]}>
        {rail.map((item, index) => <Notch key={item.key} month={item} y={END + (index + 0.5) * pitch} pitch={pitch} on={item.key === now} finger={finger} hold={hold} />)}
      </View></GestureDetector>
      {rail.map((item, index) => index > 0 && item.year !== rail[index - 1]!.year
        && <Year key={item.year} year={item.year} y={END + (index + 0.5) * pitch} start={start} finger={finger} hold={hold} />)}
      {month && <Reanimated.View pointerEvents="none" accessibilityElementsHidden
        style={[styles.label, { height: labelHeight, width: 196 * theme.scale, backgroundColor: theme.dark ? theme.hover : theme.surface, borderColor: theme.border }, floating]}>
        <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 25 * theme.scale, lineHeight: 31 * theme.scale, fontWeight: '800' }}>{month.label.split(' ')[0]}</Text>
        <Text numberOfLines={1} maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontVariant: ['tabular-nums'] }}>{month.year} · {month.count} {month.count === 1 ? 'upload' : 'uploads'}</Text>
      </Reanimated.View>}
    </>}
  </Reanimated.View>;
}

/** One month: longer the busier it was, and longer still near the finger. */
function Notch({ month, y, pitch, on, finger, hold }: { month: RailMonth; y: number; pitch: number; on: boolean; finger: SharedValue<number>; hold: SharedValue<number> }) {
  const theme = useAppearance();
  const thick = Math.min(3, pitch * 0.6);
  const rest = month.count ? 4 + month.weight * 4 : 3;
  const reach = month.count ? 8 : 2;
  const swell = useAnimatedStyle(() => ({ width: rest + reach * hold.value * Math.exp(-(((finger.value - y) / 34) ** 2)) }));
  return <Reanimated.View pointerEvents="none" style={[styles.notch, { top: y - thick / 2, height: thick, borderRadius: thick / 2,
    backgroundColor: on ? theme.accent : theme.muted, opacity: on ? 1 : month.count ? 0.6 : 0.3 }, swell]} />;
}

/** Where an earlier year starts, shown while dragging; it steps aside for the label. */
function Year({ year, y, start, finger, hold }: { year: number; y: number; start: number; finger: SharedValue<number>; hold: SharedValue<number> }) {
  const theme = useAppearance();
  const height = 24 * theme.scale;
  const aside = useAnimatedStyle(() => ({ opacity: hold.value * Math.max(0, Math.min(1, (Math.abs(finger.value - y) - 50) / 16)) }));
  return <Reanimated.View pointerEvents="none" accessibilityElementsHidden
    style={[styles.year, { top: start + y - height / 2, height, backgroundColor: theme.raised, borderColor: theme.line }, aside]}>
    <Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{year}</Text>
  </Reanimated.View>;
}

const styles = StyleSheet.create({
  area: { position: 'absolute', left: 0, right: 0 },
  // exactly the page's margin, so a press on a cover is always the cover's
  rail: { position: 'absolute', right: 0, width: pageFrame.paddingHorizontal },
  notch: { position: 'absolute', right: 3 },
  year: { position: 'absolute', right: 28, justifyContent: 'center', paddingHorizontal: 9, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  label: { position: 'absolute', top: 0, right: CLEAR, justifyContent: 'center', paddingHorizontal: 18, borderRadius: 18, borderWidth: 1, transformOrigin: 'right',
    shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 10 },
});
