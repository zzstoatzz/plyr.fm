import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, View, useWindowDimensions, type ViewInstance } from 'react-native';
import { GestureDetector, usePanGesture, type NativeGesture, type PanGesture } from 'react-native-gesture-handler';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import * as Haptics from 'expo-haptics';
import { clock, type Chapter } from '@plyr/next-core/chapters';
import { useAppearance } from './appearance';
import { useAdjustable } from './behaviors/use-adjustable';
import { STEP, clampTo, drawnAt, pace, restsOn } from './chapter-reel';
import { HEADER_SCALE, Text } from './Text';
import { fade, spring, springTiming } from './motion';

const HOLD_MS = 140;
const CANCEL_DX = 90;
/** from the line up to the pill: clear of the thumb and of the scrubber, where the marker shows how far the jump goes */
const RISE = 46;
/** as high as a thumb can push it: under the status bar */
const TOP = 60;
const glass = isLiquidGlassAvailable();

type Mode = 'closed' | 'drag' | 'browse';

/** The "now: <chapter>" line under the scrubber, and the glass pill that holding it pops out above the thumb, with the chapters rolling through.
 *  Hold and drag: each chapter is a detent with a selection haptic, and letting go jumps there. Letting go on the chapter
 *  that was playing when the pill opened, or sliding sideways, closes it with playback untouched. A plain
 *  tap leaves the pill open to browse: flick through it, tap a chapter to jump, tap outside to close.
 *  `onActive` is true from a touch on the line until the pill closes, so the page holds still under it.
 *  The page draws `pill` over everything else: Apple's glass draws nothing inside a scroll view (iOS 26.5). */
export function useChapterWheel({ chapters, current, seek, onPreview, onActive, guard, blocks }: {
  chapters: Chapter[]; current: number; seek?: (seconds: number) => void;
  onPreview?: (seconds: number | undefined) => void; onActive?: (active: boolean) => void; guard?: object; blocks?: (PanGesture | NativeGesture)[];
}) {
  const { width: windowWidth } = useWindowDimensions();
  const theme = useAppearance();
  const textScale = theme.scale * (theme.large ? HEADER_SCALE : 1);
  const row = 30 * textScale;
  const height = Math.round(row * 2.5);
  const pillWidth = Math.min(380, windowWidth - 32);
  const line = useRef<ViewInstance>(null);
  /** where the line is on the screen */
  const [lineTop, setLineTop] = useState<number>();
  const openedAt = useRef(0);
  const [mode, setModeState] = useState<Mode>('closed');
  const [selected, setSelected] = useState(current);
  const [origin, setOrigin] = useState(current);
  // Handlers read these refs, not render state: a release can land before the render a move asked for.
  const modeRef = useRef<Mode>('closed');
  const cancelRef = useRef(false);
  const originRef = useRef(current);
  const selection = useRef(current);
  /** where the thumb has taken the chapters, in chapters */
  const at = useRef(0);
  const rolling = useRef(false);
  const ticked = useRef(0);
  const gesture = useRef<{ last: number; moved: boolean; hold?: ReturnType<typeof setTimeout> } | null>(null);
  const flick = useRef<{ from: number; last: number; moved: boolean; velocity: number } | null>(null);
  const drawn = useRef(new Animated.Value(0)).current;
  const bloom = useRef(new Animated.Value(0)).current;
  const words = useRef(new Animated.Value(0)).current;
  const dim = useRef(new Animated.Value(1)).current;
  /** how far the thumb has gone up: the pill stays above it, as the text loupe does */
  const climb = useRef(new Animated.Value(0)).current;

  const setMode = (next: Mode) => { modeRef.current = next; setModeState(next); };
  const setCancel = (next: boolean) => {
    if (cancelRef.current === next) return;
    cancelRef.current = next;
    fade(dim, next ? 0.3 : 1, 'quick').start();
  };

  // Built once per tracklist: rebuilding Animated nodes on every detent re-attaches them to the native driver mid-spring.
  const animated = useMemo(() => ({
    // fade what's on the glass, never the glass: it stops drawing below full opacity
    words: Animated.multiply(words, dim),
    line: words.interpolate({ inputRange: [0, 1], outputRange: [1, 0.45] }),
    pill: [{ translateY: Animated.add(Animated.multiply(climb, bloom), bloom.interpolate({ inputRange: [0, 1], outputRange: [RISE + height / 2, 0] })) },
      { scaleX: bloom.interpolate({ inputRange: [0, 1], outputRange: [0.12, 1] }) }, { scaleY: bloom.interpolate({ inputRange: [0, 1], outputRange: [0.04, 1] }) }],
    items: chapters.map((_, index) => {
      const d = drawn.interpolate({ inputRange: [index - 2, index + 2], outputRange: [2, -2], extrapolate: 'clamp' });
      return {
        opacity: d.interpolate({ inputRange: [-1.6, -1, 0, 1, 1.6], outputRange: [0, 0.38, 1, 0.38, 0] }),
        transform: [{ perspective: 500 }, { translateY: d.interpolate({ inputRange: [-2, -1, 0, 1, 2], outputRange: [-1.5 * row, -0.86 * row, 0, 0.86 * row, 1.5 * row] }) },
          { rotateX: d.interpolate({ inputRange: [-2, 0, 2], outputRange: ['80deg', '0deg', '-80deg'] }) }, { scale: d.interpolate({ inputRange: [-1, 0, 1], outputRange: [0.82, 1, 0.82], extrapolate: 'clamp' }) }],
      };
    }),
  }), [chapters, row, height, drawn, bloom, words, dim, climb]);

  useEffect(() => { onPreview?.(mode !== 'closed' && selected !== origin ? chapters[selected]?.start : undefined); }, [mode, selected, origin, chapters, onPreview]);
  // Browsing holds the page still too, so the first flick on a fresh pill can't scroll the page instead.
  useEffect(() => { if (mode === 'browse') onActive?.(true); }, [mode, onActive]);
  useEffect(() => () => { onPreview?.(undefined); onActive?.(false); if (gesture.current?.hold) clearTimeout(gesture.current.hold); }, [onPreview, onActive]);
  // A new track leaves an open pill pointing at the old tracklist.
  const known = !!chapters[current];
  useEffect(() => { if (modeRef.current !== 'closed') close(); }, [chapters, known]);
  const open = mode !== 'closed';
  // A flick keeps rolling after the finger is gone, and each chapter it passes still ticks.
  useEffect(() => {
    const id = drawn.addListener(({ value }) => { if (modeRef.current !== 'closed') choose(clampTo(Math.round(value), chapters.length)); });
    return () => drawn.removeListener(id);
  }, [drawn, chapters]);

  const handlers = useRef({ close() {}, lineBegin() {}, lineMove(_dx: number, _dy: number, _velocity: number) {}, lineEnd(_canceled: boolean) {}, wheelBegin(_touch: number) {}, wheelMove(_dy: number, _velocity: number) {}, wheelEnd(_y: number, _touch: number) {} });
  const lineActive = useRef(false);
  const linePan = usePanGesture({
    runOnJS: true, enabled: !!seek, block: blocks, minDistance: 4,
    onBegin: () => { lineActive.current = false; handlers.current.lineBegin(); },
    onUpdate: event => { lineActive.current = true; handlers.current.lineMove(event.translationX, event.translationY, event.velocityY); },
    onFinalize: event => handlers.current.lineEnd(event.canceled && lineActive.current),
  });
  const wheelPan = usePanGesture({
    runOnJS: true, enabled: mode === 'browse', block: blocks, minDistance: 4,
    onBegin: event => handlers.current.wheelBegin(event.absoluteY),
    onUpdate: event => handlers.current.wheelMove(event.translationY, event.velocityY),
    onFinalize: event => handlers.current.wheelEnd(event.y, event.absoluteY),
  });

  const chapter = chapters[current];
  const picked = chapters[selected] ?? chapter;
  const said = (item?: Chapter) => item ? `${item.title}${item.artist ? ` by ${item.artist}` : ''}` : '';
  const adjustable = useAdjustable({ label: 'Chapters', value: selected, min: 0, max: chapters.length - 1, step: 1,
    text: `${said(picked)}, ${clock(picked?.start)}`, onChange: index => turnTo(index) });
  if (!chapter) return {};

  function choose(next: number) {
    if (next === selection.current) return;
    selection.current = next;
    setSelected(next);
    // a fast roll passes chapters quicker than the phone can tap them out
    if (Date.now() - ticked.current < 35) return;
    ticked.current = Date.now();
    void Haptics.selectionAsync().catch(() => {});
  }
  function roll(by: number) {
    at.current = Math.max(-2, Math.min(chapters.length + 1, at.current + by));
    drawn.setValue(drawnAt(at.current, chapters.length));
  }
  function place() { line.current?.measureInWindow((_x, y) => setLineTop(y)); }
  function show(next: Mode) {
    originRef.current = current;
    setOrigin(current);
    selection.current = current;
    setSelected(current);
    setCancel(false);
    climb.setValue(0);
    at.current = current;
    rolling.current = false;
    drawn.stopAnimation();
    drawn.setValue(current);
    openedAt.current = Date.now();
    setMode(next);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    spring(bloom, 1, 'settle', { reduce: theme.reduceMotion }).start();
    fade(words, 1, 'calm').start();
  }
  function close(commit = false) {
    const target = selection.current;
    if (commit && seek && target !== originRef.current && chapters[target]) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      seek(chapters[target].start);
    }
    if (gesture.current?.hold) clearTimeout(gesture.current.hold);
    gesture.current = null;
    flick.current = null;
    setCancel(false);
    onActive?.(false);
    modeRef.current = 'closed';
    drawn.stopAnimation();
    fade(words, 0, 'quick').start();
    // timed, so it's gone when it looks gone: a spring's last bit of travel leaves a sliver of glass behind
    springTiming(bloom, 0, 'snap', { reduce: theme.reduceMotion }).start(({ finished }) => {
      if (finished && modeRef.current === 'closed') setModeState('closed');
    });
  }
  function pick(index: number) {
    selection.current = clampTo(index, chapters.length);
    close(true);
  }
  function turnTo(index: number) {
    at.current = index;
    drawn.setValue(index);
  }

  // Native gestures, not JS responders: the sheet's pull and the page's scroll are native too, and a native recognizer
  // takes a touch from a JS responder whatever it answers. These block both, so a drag that starts here stays here.
  function lineBegin() {
    if (!seek || modeRef.current === 'browse') return;
    place();
    onActive?.(true);
    gesture.current = { last: 0, moved: false,
      hold: setTimeout(() => { if (gesture.current && modeRef.current === 'closed') show('drag'); }, HOLD_MS) };
  }
  function lineMove(dx: number, dy: number, velocity: number) {
    const drag = gesture.current;
    if (!drag) return;
    if (modeRef.current === 'closed') { clearTimeout(drag.hold); show('drag'); }
    if (modeRef.current !== 'drag') return;
    drag.moved = true;
    setCancel(Math.abs(dx) > CANCEL_DX);
    roll((drag.last - dy) / STEP * pace(velocity));
    drag.last = dy;
    climb.setValue(Math.max(Math.min(0, TOP + RISE + height - (lineTop ?? 0)), Math.min(0, dy)));
  }
  function lineEnd(canceledBySystem: boolean) {
    const drag = gesture.current;
    if (!drag) return;
    clearTimeout(drag.hold);
    if (modeRef.current === 'drag' && (drag.moved || canceledBySystem)) { close(drag.moved && !canceledBySystem && !cancelRef.current); return; }
    gesture.current = null;
    if (modeRef.current === 'closed') show('browse');
    else setMode('browse');
  }
  function wheelBegin(touch: number) {
    if (modeRef.current !== 'browse') return;
    // a touch on a pill that's still rolling only stops it
    drawn.stopAnimation(value => { at.current = value; });
    flick.current = { from: touch, last: 0, moved: rolling.current, velocity: 0 };
    rolling.current = false;
  }
  function wheelMove(dy: number, velocity: number) {
    const state = flick.current;
    if (!state) return;
    state.moved = true;
    state.velocity = velocity;
    roll((state.last - dy) / STEP);
    state.last = dy;
  }
  function wheelEnd(y: number, touch: number) {
    const state = flick.current;
    // when the phone is busy a quick flick can be over before any of its moves arrive: it's still not a tap
    const travel = state && !state.moved ? touch - state.from : 0;
    if (Math.abs(travel) > 10) wheelMove(travel, travel / 0.1);
    flick.current = null;
    if (!state) return;
    if (state.moved) {
      at.current = restsOn(at.current, state.velocity, chapters.length);
      rolling.current = true;
      spring(drawn, at.current, 'settle', { reduce: theme.reduceMotion }).start(({ finished }) => { if (finished) rolling.current = false; });
      return;
    }
    // A tap: the row under the finger, counted from the middle of the pill.
    pick(selection.current + Math.round((y - height / 2) / row));
  }
  handlers.current = { close: () => close(), lineBegin, lineMove, lineEnd, wheelBegin, wheelMove, wheelEnd };

  const caption = { fontFamily: theme.fontFamily, fontSize: 13 * theme.scale };
  const maxScale = theme.large ? HEADER_SCALE : undefined;

  return {
    line: <View style={styles.anchor} {...guard}>
      <GestureDetector gesture={linePan}><Animated.View ref={line} accessible accessibilityRole="button"
        accessibilityLabel={`now: ${said(chapter)}`}
        accessibilityHint={seek ? 'Opens the chapters' : undefined}
        accessibilityState={{ expanded: open, disabled: !seek }}
        onAccessibilityTap={seek ? () => { place(); show('browse'); } : undefined}
        style={[styles.line, { opacity: animated.line }]}>
        <Text numberOfLines={1} maxFontSizeMultiplier={maxScale} style={{ ...caption, color: theme.accent }}>now: {chapter.title}</Text>
      </Animated.View></GestureDetector>
    </View>,
    pill: open && lineTop !== undefined && <View pointerEvents={mode === 'browse' ? 'box-none' : 'none'} style={StyleSheet.absoluteFill}>
    {/* While the pill is still blooming open it's smaller than it will be, so a quick flick can land past its edge. */}
    {mode === 'browse' && <View style={StyleSheet.absoluteFill} onTouchStart={() => { if (Date.now() - openedAt.current > 400) close(); }} />}
    <GestureDetector gesture={wheelPan}><Animated.View {...adjustable} accessible={mode === 'browse'} accessibilityViewIsModal={mode === 'browse'}
      accessibilityHint="Swipe up or down to choose, double tap to jump there" onAccessibilityTap={() => close(true)}
      onAccessibilityEscape={() => close()}
      style={[styles.pill, { left: (windowWidth - pillWidth) / 2, width: pillWidth, height, top: lineTop - RISE - height, transform: animated.pill }]}>
      <GlassView isInteractive glassEffectStyle="regular" colorScheme={theme.dark ? 'dark' : 'light'} tintColor={theme.background + '77'}
        style={[StyleSheet.absoluteFill, { borderRadius: height / 2 }, !glass && { backgroundColor: theme.background + 'f2', borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border }]}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.words, { borderRadius: height / 2, opacity: animated.words }]}>
        {chapters.map((item, index) => {
          // the pill shows three; a few more are kept ready for a fast roll
          if (Math.abs(index - selected) > 6) return null;
          const isSelected = index === selected;
          return <Animated.View key={item.start} style={[styles.row, { height: row, top: (height - row) / 2 }, animated.items[index]]}>
            <Text maxFontSizeMultiplier={maxScale} style={{ ...caption, color: isSelected ? theme.accent : theme.text, fontVariant: ['tabular-nums'] }}>{clock(item.start)}</Text>
            <Text numberOfLines={1} maxFontSizeMultiplier={maxScale} style={{ flexShrink: 1, fontFamily: theme.fontFamily, fontSize: 17 * theme.scale, color: theme.text, fontWeight: '600' }}>
              {item.title}{item.artist ? <Text style={{ ...caption, color: theme.muted, fontWeight: '400' }}>  {item.artist}</Text> : null}
            </Text>
          </Animated.View>;
        })}
      </Animated.View>
      </GlassView>
    </Animated.View></GestureDetector>
    </View>,
  };
}

const styles = StyleSheet.create({
  anchor: { flex: 1, alignItems: 'center', zIndex: 10 },
  line: { maxWidth: '100%', paddingHorizontal: 10, paddingVertical: 4 },
  pill: { position: 'absolute' },
  words: { overflow: 'hidden' },
  row: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: 9, paddingHorizontal: 28 },
});
