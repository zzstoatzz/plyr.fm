import { router } from 'expo-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';
import { ringArcs, type PillItem, type PillStage, type PillView } from '@plyr/next-core/job-pill';
import { crossfadeTiming, reducedMorph, type Box } from '@plyr/next-core/motion/morph';
import { springEase } from '@plyr/next-core/motion/springs';
import { useAppearance } from './appearance';
import { glassSurface } from './materials';
import { HEADER_SCALE, Text } from './Text';
import { jobPill, usePill, type PillCover } from './job-pill';
import { springTiming } from './motion';
import { uploadQueue } from './publishing/upload-queue';
import { retryUpload, stopUploads } from './publishing/album-uploads';
import { getAuth } from './auth-state';

const AMBER = '#f2c078';
const settle = springEase('settle');
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

function coverUri(cover: PillCover | undefined) {
  return typeof cover === 'string' ? cover : cover?.uri;
}
// no picture yet: a tint from the name, so the same album always looks the same
function tint(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360}, 50%, 50%)`;
}

function Art({ view, size, round }: { view: PillView<PillCover>; size: number; round?: boolean }) {
  const uri = coverUri(view.covers[0]);
  const style = { width: size, height: size, borderRadius: round ? size / 2 : size * 0.2, backgroundColor: tint(view.title) };
  return uri ? <Image source={{ uri }} style={style} /> : <View style={style} />;
}

/**
 * The pill's ending is one shape: the ring closes ("closing"), then the same background and cover stretch
 * into the full-width bar ("grown"), and later fold back to a check ("leaving"). Same machine as web.
 */
type Shape = 'pill' | 'closing' | 'grown' | 'leaving';
function useShape(stage: PillStage | undefined) {
  const current = useRef<Shape>('pill');
  const [shape, setShape] = useState<Shape>('pill');
  const set = (next: Shape) => { current.current = next; setShape(next); };
  useEffect(() => {
    if (stage !== 'finished') { set(stage === 'leaving' ? 'leaving' : 'pill'); return; }
    if (current.current !== 'pill') { if (current.current !== 'closing') set('grown'); return; }
    set('closing');
    const timer = setTimeout(() => set('grown'), settle.duration);
    return () => clearTimeout(timer);
  }, [stage]);
  return shape;
}

// where the background and the cover sit in each look, across the stack's width
type Look = { height: number; shell: Box; cover: Box };
const PILL = 46, BAR = 60, TILE = 44;
function pillLook(width: number, pillWidth: number): Look {
  const x = (width - pillWidth) / 2;
  return { height: PILL, shell: { x, y: 0, width: pillWidth, height: PILL, radius: PILL / 2 }, cover: { x: x + 9.5, y: 9.5, width: 27, height: 27, radius: 13.5 } };
}
function barLook(width: number): Look {
  return { height: BAR, shell: { x: 0, y: 0, width, height: BAR, radius: 18 }, cover: { x: 8, y: 8, width: TILE, height: TILE, radius: TILE * 0.2 } };
}
type Morph = { shape: Shape; from: Look; to: Look };

/** Background jobs as one pill: the cover ringed with progress, one arc per job. Tap opens the list. */
export function JobPill() {
  const view = usePill();
  const theme = useAppearance();
  const [open, setOpen] = useState(false);
  const shape = useShape(view?.stage);
  const [width, setWidth] = useState(0);
  const pillWidth = useRef(0);
  const [morph, setMorph] = useState<Morph>();
  const t = useRef(new Animated.Value(1)).current;
  // before paint, so the bar's first frame is drawn exactly where the pill was
  useLayoutEffect(() => {
    if (shape !== 'grown' && shape !== 'leaving') { setMorph(undefined); return; }
    setOpen(false);
    const end = shape === 'grown' ? barLook(width) : pillLook(width, PILL);
    const start = morph ? morph.to : shape === 'grown' ? pillLook(width, pillWidth.current || PILL) : end;
    const still = theme.reduceMotion || !width;
    setMorph({ shape, from: still ? end : start, to: end });
    t.setValue(0);
    Animated.timing(t, { toValue: 1, duration: still ? reducedMorph.duration : settle.duration, easing: Easing.linear, useNativeDriver: false }).start();
  }, [shape]); // eslint-disable-line react-hooks/exhaustive-deps
  // a later width (first layout, rotation) re-lays the settled look where it now belongs
  useLayoutEffect(() => {
    setMorph(current => {
      if (!current) return current;
      const look = current.shape === 'grown' ? barLook(width) : pillLook(width, PILL);
      return { ...current, from: look, to: look };
    });
  }, [width]);
  if (!view) return null;
  const label = { color: theme.text, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '700' as const };
  const quiet = { ...label, color: theme.muted, fontWeight: '500' as const };
  const surface = [glassSurface(theme), { boxShadow: theme.dark ? '0px 8px 24px #0000004d' : '0px 8px 24px #00000024' }];
  const measure = { onLayout: (event: { nativeEvent: { layout: { width: number } } }) => setWidth(event.nativeEvent.layout.width) };

  if (morph && morph.shape === shape) {
    return <View {...measure} pointerEvents="box-none" role="status" accessibilityLabel={view.announce} style={{ alignSelf: 'stretch' }}>
      <Finish view={view} morph={morph} t={t} still={morph.from === morph.to} surface={surface} label={label} quiet={quiet} />
    </View>;
  }

  const ring = ringArcs(view.arcs, 18);
  // only queue jobs the queue can still stop; private saves and records being written finish
  const stoppable = view.items.filter(item => item.state !== 'done' && item.state !== 'problem' && uploadQueue.stoppable(item.id)).map(item => item.id);
  const amber = view.stage === 'problem';
  return <View {...measure} pointerEvents="box-none" style={{ alignSelf: 'stretch', alignItems: 'center', gap: 8 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={view.announce} accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)}
      onLayout={event => { pillWidth.current = event.nativeEvent.layout.width; }}
      style={({ pressed }) => [...surface, { borderRadius: 999, flexDirection: 'row', alignItems: 'center', gap: 8, height: PILL, maxWidth: '100%', paddingLeft: 4, paddingRight: 14, transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
      <View style={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center', opacity: view.paused ? 0.45 : 1 }}>
        <Svg width={38} height={38} viewBox="0 0 40 40" style={{ position: 'absolute' }}>
          {ring.arcs.map((arc, index) => <G key={index}>
            <Circle cx={20} cy={20} r={18} fill="none" stroke={theme.dark ? '#ffffff2e' : '#00000024'} strokeWidth={3} strokeLinecap="round" strokeDasharray={`${arc.length} ${ring.circumference}`} rotation={arc.rotate} origin="20, 20" />
            <Fill filled={arc.filled} length={arc.length} circumference={ring.circumference} rotate={arc.rotate} color={arc.problem ? AMBER : theme.accent} still={theme.reduceMotion} />
          </G>)}
        </Svg>
        <Art view={view} size={27} round />
      </View>
      <Text numberOfLines={1} maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={[view.paused ? quiet : label, amber && { color: AMBER }, { flexShrink: 1, fontVariant: ['tabular-nums'] }]}>{shape === 'closing' ? 'up' : view.label}{amber && view.total > 1 ? ` · ${view.problems}` : ''}</Text>
    </Pressable>
    {open && <View style={[...surface, { borderRadius: 16, padding: 12, width: 300, maxWidth: '100%', gap: 2 }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 }}>
        <Art view={view} size={40} />
        <Text numberOfLines={1} style={[label, { flex: 1 }]}>{view.title}</Text>
        {stoppable.length > 0 && <Chip label="stop" onPress={() => void stopUploads(getAuth(), stoppable.filter(id => uploadQueue.stoppable(id))).catch(() => undefined)} />}
        {view.stage !== 'going' && <Chip label="clear" onPress={() => { jobPill.dismiss(); setOpen(false); }} />}
      </View>
      {view.items.map((item, index) => <Row key={item.id} item={item} index={index} onFix={() => { setOpen(false); router.navigate('/upload'); }} />)}
    </View>}
  </View>;
}

function Chip({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useAppearance();
  return <Pressable accessibilityRole="button" onPress={onPress} hitSlop={6}
    style={({ pressed }) => ({ borderRadius: 999, paddingHorizontal: 12, minHeight: 32, justifyContent: 'center', backgroundColor: theme.dark ? '#ffffff14' : '#0000000d', opacity: pressed ? 0.7 : 1 })}>
    <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, fontWeight: '700' }}>{label}</Text>
  </Pressable>;
}

function Row({ item, index, onFix }: { item: PillItem<PillCover>; index: number; onFix: () => void }) {
  const theme = useAppearance();
  const text = { fontFamily: theme.fontFamily, fontSize: 14 * theme.scale };
  return <View accessible accessibilityLabel={item.detail ?? item.title} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 }}>
    <Text style={[text, { color: theme.muted, width: 22, fontSize: 12 * theme.scale, fontVariant: ['tabular-nums'] }]}>{String(index + 1).padStart(2, '0')}</Text>
    <Text numberOfLines={1} style={[text, { flex: 1, color: item.state === 'waiting' ? theme.muted : theme.text }]}>{item.title}</Text>
    {item.state === 'done' && <Text style={[text, { color: theme.accent, fontWeight: '700' }]}>✓</Text>}
    {item.state === 'problem' && <>
      <Text style={[text, { color: theme.dark ? AMBER : '#a35f00' }]}>{item.reason}</Text>
      {uploadQueue.retryable(item.id)
        ? <Pressable accessibilityRole="button" accessibilityLabel={`try ${item.title} again`} onPress={() => void retryUpload(getAuth(), item.id)} hitSlop={8}><Text style={[text, { color: theme.accent, fontWeight: '700' }]}>try again</Text></Pressable>
        : <Pressable accessibilityRole="link" onPress={onFix} hitSlop={8}><Text style={[text, { color: theme.accent, fontWeight: '700' }]}>fix</Text></Pressable>}
    </>}
    {(item.state === 'moving' || item.state === 'paused' || item.state === 'waiting') &&
      <Text style={[text, { color: theme.muted, fontSize: 12 * theme.scale, fontVariant: ['tabular-nums'] }]}>{item.state === 'paused' ? 'paused' : item.word ?? (item.state === 'waiting' ? '' : `${Math.round((item.progress ?? 0) * 100)}%`)}</Text>}
  </View>;
}

// an arc's color slides to its new length on the settle curve, so the ring visibly closes at the end
function Fill({ filled, length, circumference, rotate, color, still }: { filled: number; length: number; circumference: number; rotate: number; color: string; still: boolean }) {
  const drawn = useRef(new Animated.Value(filled)).current;
  useEffect(() => {
    springTiming(drawn, filled, 'settle', { reduce: still, useNativeDriver: false }).start();
  }, [drawn, filled, still]);
  const offset = drawn.interpolate({ inputRange: [0, length || 1], outputRange: [length, 0], extrapolate: 'clamp' });
  return <AnimatedCircle cx={20} cy={20} r={18} fill="none" stroke={color} strokeWidth={3} strokeLinecap="round"
    strokeDasharray={`${length} ${circumference * 2}`} strokeDashoffset={offset} rotation={rotate} origin="20, 20" />;
}

const STEPS = Array.from({ length: 31 }, (_, index) => index / 30);
type TextStyle = { color: string; fontFamily?: string; fontSize: number; fontWeight: '500' | '700' };

/** The bar the pill grows into (or the check it folds back to): one background and one cover, morphed on the settle spring. */
function Finish({ view, morph, t, still, surface, label, quiet }: {
  view: PillView<PillCover>; morph: Morph; t: Animated.Value; still: boolean; surface: object[]; label: TextStyle; quiet: TextStyle;
}) {
  const theme = useAppearance();
  const { from, to } = morph, grown = morph.shape === 'grown';
  // the spring is baked into one timeline, like web's keyframes; parts in only one look crossfade on it
  const p = t.interpolate({ inputRange: STEPS, outputRange: STEPS.map(settle.easing) });
  const lerp = (a: number, b: number) => a === b ? a : p.interpolate({ inputRange: [0, 1], outputRange: [a, b] });
  const box = (a: Box, b: Box) => ({ position: 'absolute' as const, left: lerp(a.x, b.x), top: lerp(a.y, b.y), width: lerp(a.width, b.width), height: lerp(a.height, b.height), borderRadius: lerp(a.radius ?? 0, b.radius ?? 0) });
  const { leave, arrive } = crossfadeTiming(settle.duration);
  const fade = (timing: { delay: number; duration: number }, a: number, b: number) => still ? b
    : t.interpolate({ inputRange: [timing.delay / settle.duration, (timing.delay + timing.duration) / settle.duration], outputRange: [a, b], extrapolate: 'clamp' });
  // the ring hugs the cover: 38 around 27 in the pill
  const ring = (cover: Box): Box => { const pad = cover.width * 11 / 54; return { x: cover.x - pad, y: cover.y - pad, width: cover.width + pad * 2, height: cover.height + pad * 2 }; };
  const uri = coverUri(view.covers[0]);
  return <Animated.View pointerEvents="box-none" style={{ height: lerp(from.height, to.height), opacity: still ? t : 1 }}>
    <Animated.View pointerEvents={grown ? 'auto' : 'none'} style={[...surface, box(from.shell, to.shell)]} />
    <Animated.View pointerEvents="none" style={[box(ring(from.cover), ring(to.cover)), { opacity: grown ? fade(leave, 1, 0) : fade(arrive, 0, 1) }]}>
      <Svg width="100%" height="100%" viewBox="0 0 40 40"><Circle cx={20} cy={20} r={18} fill="none" stroke={theme.accent} strokeWidth={3} /></Svg>
    </Animated.View>
    <Animated.View style={[box(from.cover, to.cover), { overflow: 'hidden', backgroundColor: tint(view.title) }]}>
      {uri && <Image source={{ uri }} style={StyleSheet.absoluteFill} />}
      {!grown && <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: '#00000073', alignItems: 'center', justifyContent: 'center', opacity: fade(arrive, 0, 1) }]}>
        <Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={{ color: '#fff', fontSize: 12, fontWeight: '700' }}>✓</Text>
      </Animated.View>}
    </Animated.View>
    {grown && !still && <Animated.View pointerEvents="none" style={{ position: 'absolute', left: from.shell.x + 50, top: 0, height: PILL, justifyContent: 'center', opacity: fade(leave, 1, 0) }}>
      <Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={label}>up</Text>
    </Animated.View>}
    <Animated.View pointerEvents={grown ? 'box-none' : 'none'} style={{ position: 'absolute', left: 8 + TILE + 12, right: 10, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 12,
      opacity: grown ? fade(arrive, 0, 1) : fade(leave, 1, 0) }}>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={label}>{view.title}</Text>
        <Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={quiet}>up</Text>
      </View>
      {view.href && <Pressable accessibilityRole="link" onPress={() => router.navigate((view.total > 1 ? '/portal' : view.href) as never)}
        style={({ pressed }) => ({ backgroundColor: theme.accent, borderRadius: 999, paddingHorizontal: 14, minHeight: 36, justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
        <Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={{ ...label, color: theme.onAccent }}>open</Text>
      </Pressable>}
    </Animated.View>
  </Animated.View>;
}
