import { Canvas, createPicture, Group, Picture, type SkPicture } from '@shopify/react-native-skia';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import { cancelAnimation, Easing, useAnimatedReaction, useDerivedValue, useSharedValue, withDecay, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';
import { atlasSummary, loadAtlas } from '@plyr/next-core/atlas/load';
import { api } from '../api-client';
import { fitView, type AtlasView } from '@plyr/next-core/atlas/view';
import { useAppearance } from '../appearance';
import { Status, useResource } from '../CatalogPieces';
import { Round } from '../HeroPieces';
import { Minus, Plus } from '../icons';
import { glassSurface } from '../materials';
import { Text } from '../Text';
import { AtlasSelection } from './AtlasSelection';
import { useAtlasBench } from './bench';
import { keepOnMap, panView, shiftBetween, strayed, zoomAbout, zoomBetween } from './camera';
import { AtlasImages, recordScene, useAtlasFonts } from './picture';
import { buildScene, hitTest, prepareAtlas, type PreparedAtlas, type Rect } from './scene';

const OVERSCAN = 0.3;
const fetchAtlas = () => loadAtlas(api.atlas);
const EMPTY = createPicture(() => {});

export default function Atlas() {
  const theme = useAppearance();
  // fm.plyr.next://atlas?bench=1 runs a scripted pinch and logs frame times, for profiling on a device or simulator
  const { bench } = useLocalSearchParams<{ bench?: string }>();
  const result = useResource(fetchAtlas);
  const atlas = useMemo(() => result.data && prepareAtlas(result.data), [result.data]);
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [free, setFree] = useState<{ y: number; height: number }>();
  const [header, setHeader] = useState<Rect>();
  const clear = useMemo(() => size && free && header ? { top: header.y + header.h, bottom: Math.max(0, size.height - free.y - free.height), header } : undefined, [size, free, header]);
  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize(old => old?.width === width && old.height === height ? old : { width, height });
  };
  return <View style={[styles.fill, { backgroundColor: theme.background }]} onLayout={onLayout}>
    {atlas && size && clear ? <AtlasMap key={`${size.width}x${size.height}`} atlas={atlas} width={size.width} height={size.height} clear={clear} bench={bench === '1'} />
      : <View style={styles.notice}><Status loading={!result.error} error={result.error && 'could not load the atlas.'} retry={result.retry} /></View>}
    {/* the space the tab bar and player leave free, measured so overlays and the opening view keep clear of them */}
    <SafeAreaView edges={['bottom']} pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={styles.fill} onLayout={event => {
        const { y, height } = event.nativeEvent.layout;
        setFree(old => old?.y === y && old.height === height ? old : { y, height });
      }} />
    </SafeAreaView>
    <View pointerEvents="none" style={styles.header} onLayout={event => {
      const { x, y, width: w, height: h } = event.nativeEvent.layout;
      setHeader(old => old?.x === x && old.y === y && old.w === w && old.h === h ? old : { x, y, w, h });
    }}>
      <View style={[StyleSheet.absoluteFill, styles.chip, { backgroundColor: theme.background }]} />
      <Text accessibilityRole="header" aria-level={1} style={[styles.title, { color: theme.text, fontSize: 28 * theme.scale, textShadowColor: theme.background }]}>atlas</Text>
      <Text style={{ color: theme.muted, fontSize: 13 * theme.scale, textShadowColor: theme.background, textShadowRadius: 8 }}>
        {result.data ? atlasSummary(result.data) : 'the catalog, mapped by sound'}
      </Text>
    </View>
  </View>;
}

function AtlasMap({ atlas, width, height, clear, bench }: { atlas: PreparedAtlas; width: number; height: number; clear: { top: number; bottom: number; header: Rect }; bench: boolean }) {
  const theme = useAppearance();
  const opening = () => fitView(atlas.xs, atlas.ys, width, height, clear.top, clear.bottom + 64);
  const [first] = useState(opening);
  const { bounds } = atlas;
  // the camera lives on the UI thread: gestures and glides move it there and the drawn picture follows, with no React render per frame
  const zoom = useSharedValue(first.zoom);
  const panX = useSharedValue(first.panX);
  const panY = useSharedValue(first.panY);
  const drawn = useSharedValue<{ picture: SkPicture; view: AtlasView } | null>(null);
  const pending = useSharedValue(false);
  const gliding = useSharedValue(false);
  const caught = useSharedValue(false);
  const glideLeft = useSharedValue(0);
  const lastPan = useSharedValue(0);
  const zoomAnim = useSharedValue<{ from: AtlasView; to: AtlasView; fx: number; fy: number } | null>(null);
  const progress = useSharedValue(0);
  const reduceMotion = theme.reduceMotion;
  const moved = useRef(false);
  const [selected, setSelected] = useState(-1);
  const [pill, setPill] = useState({ w: 0, h: 0 });
  // labels keep out from under the title chip and the zoom pill
  const keepOut = useMemo(() => [clear.header, { x: width - 12 - pill.w, y: height - clear.bottom - 12 - pill.h, w: pill.w, h: pill.h }], [clear, width, height, pill]);

  const fonts = useAtlasFonts();
  const look = useRef({ atlas, width, height, selected, keepOut, theme, fonts });
  look.current = { atlas, width, height, selected, keepOut, theme, fonts };
  const frame = useRef(0);
  /** record the map for wherever the camera is now; the UI thread keeps moving the old picture until this one lands */
  const redraw = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const { atlas, width, height, selected, keepOut, theme, fonts } = look.current;
      const view = { zoom: zoom.value, panX: panX.value, panY: panY.value };
      try {
        const scene = buildScene(atlas, { width, height, view, dark: theme.dark, overscan: OVERSCAN, selected, keepOut });
        drawn.value = { picture: recordScene(atlas, scene, { ...theme, fonts }, images.current!), view };
      } finally {
        pending.value = false;
      }
    });
  }, [zoom, panX, panY, drawn, pending]);
  const images = useRef<AtlasImages>(undefined);
  if (!images.current) images.current = new AtlasImages(() => redraw());
  useEffect(() => () => { images.current?.dispose(); cancelAnimationFrame(frame.current); }, []);

  // the tab bar's inset can land a layout pass late: keep the opening view clear of it until the person moves the map
  useEffect(() => {
    if (moved.current) return;
    const view = opening();
    zoom.value = view.zoom;
    panX.value = view.panX;
    panY.value = view.panY;
    redraw();
  }, [atlas, width, height, clear.top, clear.bottom]);
  useEffect(() => { redraw(); }, [selected, keepOut, theme.dark, theme.background, theme.accent, theme.fontFamily, fonts, redraw]);

  // a redraw as soon as the moved picture would show an edge or the wrong level of detail
  useAnimatedReaction(
    () => drawn.value !== null && strayed(shiftBetween(drawn.value.view, { zoom: zoom.value, panX: panX.value, panY: panY.value }, width, height), width, height, OVERSCAN),
    stray => {
      if (stray && !pending.value) {
        pending.value = true;
        scheduleOnRN(redraw);
      }
    }, [width, height, redraw]);
  const transform = useDerivedValue(() => {
    if (!drawn.value) return [{ scale: 1 }];
    const s = shiftBetween(drawn.value.view, { zoom: zoom.value, panX: panX.value, panY: panY.value }, width, height);
    return [{ translateX: s.tx }, { translateY: s.ty }, { scale: s.k }];
  }, [width, height]);
  const picture = useDerivedValue(() => drawn.value?.picture ?? EMPTY);

  /** the gesture is over: ease back over the catalog if it drifted off, then draw crisp */
  const rest = (duration = 220) => {
    'worklet';
    const at = { zoom: zoom.value, panX: panX.value, panY: panY.value };
    const kept = keepOnMap(at, bounds);
    if (kept !== at) {
      panX.value = withTiming(kept.panX, { duration });
      panY.value = withTiming(kept.panY, { duration }, done => { if (done) scheduleOnRN(redraw); });
    } else scheduleOnRN(redraw);
  };
  const stopAll = () => {
    'worklet';
    cancelAnimation(panX);
    cancelAnimation(panY);
    cancelAnimation(progress);
    zoomAnim.value = null;
    gliding.value = false;
    glideLeft.value = 0;
  };
  useAnimatedReaction(() => progress.value, t => {
    const a = zoomAnim.value;
    if (!a) return;
    const v = zoomBetween(a.from, a.to, t, a.fx, a.fy, width, height);
    zoom.value = v.zoom;
    panX.value = v.panX;
    panY.value = v.panY;
  }, [width, height]);

  const markMoved = useCallback(() => { moved.current = true; }, []);
  /** zoom by `factor` about (x, y); a press while one is easing builds on where that one was heading */
  const zoomAt = (factor: number, x = width / 2, y = height / 2) => {
    'worklet';
    scheduleOnRN(markMoved);
    const now = { zoom: zoom.value, panX: panX.value, panY: panY.value };
    const from = zoomAnim.value ? zoomAnim.value.to : now;
    const to = zoomAbout(from, factor, x, y, width, height);
    stopAll();
    if (reduceMotion) {
      zoom.value = to.zoom;
      panX.value = to.panX;
      panY.value = to.panY;
      rest(0);
      return;
    }
    // ease from where the camera is, toward the target
    zoomAnim.value = { from: now, to, fx: x, fy: y };
    progress.value = 0;
    progress.value = withTiming(1, { duration: 260, easing: Easing.linear }, done => {
      if (!done) return;
      zoomAnim.value = null;
      rest();
    });
  };

  const tapAt = useCallback((x: number, y: number) => {
    // the touch stopped any glide or eased zoom where it was: draw the map there
    redraw();
    // a touch that stopped a glide only stops it, like a scroll view
    if (caught.value) { caught.value = false; return; }
    const view = { zoom: zoom.value, panX: panX.value, panY: panY.value };
    const hit = hitTest(atlas, { width, height, view }, x, y);
    if (hit && 'artist' in hit) {
      const artist = atlas.data.artists[hit.artist];
      router.push({ pathname: '/u/[handle]', params: { handle: artist.handle || artist.did } });
    } else setSelected(hit ? hit.point : -1);
  }, [atlas, width, height, redraw]);

  const pinching = useSharedValue(false);
  const panGesture = usePanGesture({
    maxPointers: 2,
    onBegin: () => {
      'worklet';
      caught.value = gliding.value || zoomAnim.value !== null;
      stopAll();
    },
    onActivate: () => {
      'worklet';
      scheduleOnRN(markMoved);
    },
    onUpdate: event => {
      'worklet';
      const v = panView({ zoom: zoom.value, panX: panX.value, panY: panY.value }, event.changeX, event.changeY, width, height);
      panX.value = v.panX;
      panY.value = v.panY;
      lastPan.value = Date.now();
    },
    onDeactivate: event => {
      'worklet';
      if (pinching.value) return;
      const scale = Math.min(width, height) * 0.42 * zoom.value;
      // a finger held still before lifting reports a stale velocity; it shouldn't fling
      const fresh = Date.now() - lastPan.value < 80;
      const [vx, vy] = fresh ? [event.velocityX, event.velocityY] : [0, 0];
      const off = keepOnMap({ zoom: zoom.value, panX: panX.value, panY: panY.value }, bounds);
      if (reduceMotion || Math.hypot(vx, vy) < 120 || off.panX !== panX.value || off.panY !== panY.value) return rest();
      // a flung pan keeps going and slows like a native scroll view, and stops at the catalog's edge
      gliding.value = true;
      glideLeft.value = 2;
      const finish = (done?: boolean) => {
        'worklet';
        if (!done || --glideLeft.value > 0) return;
        gliding.value = false;
        rest();
      };
      // velocities stay in pixels, so the glide stops at the same on-screen speed at any zoom
      panX.value = withDecay({ velocity: vx, velocityFactor: 1 / scale, deceleration: 0.997, clamp: [-bounds.x1, -bounds.x0] }, finish);
      panY.value = withDecay({ velocity: vy, velocityFactor: 1 / scale, deceleration: 0.997, clamp: [-bounds.y1, -bounds.y0] }, finish);
    }
  });
  const pinchGesture = usePinchGesture({
    onActivate: () => {
      'worklet';
      stopAll();
      pinching.value = true;
      scheduleOnRN(markMoved);
    },
    onUpdate: event => {
      'worklet';
      const v = zoomAbout({ zoom: zoom.value, panX: panX.value, panY: panY.value }, event.scaleChange, event.focalX, event.focalY, width, height);
      zoom.value = v.zoom;
      panX.value = v.panX;
      panY.value = v.panY;
    },
    onDeactivate: () => {
      'worklet';
      pinching.value = false;
      rest();
    }
  });
  const doubleTap = useTapGesture({ numberOfTaps: 2, maxDistance: 10, onActivate: event => { 'worklet'; zoomAt(2, event.x, event.y); } });
  const tap = useTapGesture({ runOnJS: true, maxDistance: 10, onActivate: event => tapAt(event.x, event.y) });
  const taps = useExclusiveGestures(doubleTap, tap);
  // taps wait for a drag or pinch to fail, so a quick flick never lands as a tap
  const gestures = useExclusiveGestures(useSimultaneousGestures(panGesture, pinchGesture), taps);

  useAtlasBench(bench, { zoom, panX, panY, width, height, done: redraw });

  useEffect(() => {
    if (selected >= 0) AccessibilityInfo.announceForAccessibility(`${atlas.data.points[selected].title}, by ${atlas.data.points[selected].artist}`);
  }, [atlas, selected]);

  return <>
    <GestureDetector gesture={gestures}>
      <View collapsable={false} style={styles.fill} accessible accessibilityIgnoresInvertColors accessibilityLabel="Catalog atlas"
        accessibilityHint="pinch to zoom, drag to move around, and tap a track to select it">
        <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
          <Group transform={transform}>
            <Picture picture={picture} />
          </Group>
        </Canvas>
      </View>
    </GestureDetector>
    <View pointerEvents="box-none" style={[styles.controls, { bottom: clear.bottom + 12 }]}>
      {selected >= 0 ? <AtlasSelection key={selected} point={atlas.data.points[selected]} onClose={() => setSelected(-1)} />
        : <View style={styles.flex} />}
      <View style={[styles.zoom, glassSurface(theme)]} onLayout={event => {
        const { width: w, height: h } = event.nativeEvent.layout;
        setPill(old => old.w === w && old.h === h ? old : { w, h });
      }}>
        <Round label="Zoom in" onPress={() => scheduleOnUI(zoomAt, 1.5)}><Plus size={20} color={theme.text} /></Round>
        <Round label="Zoom out" onPress={() => scheduleOnUI(zoomAt, 1 / 1.5)}><Minus size={20} color={theme.text} /></Round>
      </View>
    </View>
  </>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  flex: { flex: 1 },
  notice: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  header: { position: 'absolute', top: 8, left: 12, alignSelf: 'flex-start', maxWidth: '80%', gap: 2, paddingHorizontal: 12, paddingVertical: 8 },
  chip: { borderRadius: 16, opacity: 0.88 },
  title: { fontWeight: '800', letterSpacing: -0.8, textShadowRadius: 10 },
  controls: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', alignItems: 'flex-end', gap: 10 },
  zoom: { borderRadius: 28, padding: 4, gap: 4 }
});
