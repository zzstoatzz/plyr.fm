import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect as Fill, Stop } from 'react-native-svg';
import { atlasSummary, loadAtlas } from '@plyr/next-core/atlas/load';
import { api } from '../api-client';
import { flight } from '@plyr/next-core/atlas/flight';
import { clampZoom, fitView, type AtlasView } from '@plyr/next-core/atlas/view';
import { useAppearance } from '../appearance';
import { Status, sayUnlessOffline, useResource } from '../CatalogPieces';
import { Round } from '../HeroPieces';
import type { PlaylistMaker } from '@plyr/next-core/collections/playlist-maker';
import { useAuth } from '../auth';
import { playlistFor, usePlaylistMaker } from '../collections/playlist-making';
import { CornersOut, Minus, Plus } from '../icons';
import { glassSurface } from '../materials';
import { HEADER_SCALE, Text } from '../Text';
import { AtlasLayers, createCamera, pointCamera, prefetch } from './AtlasLayers';
import { AtlasSelection } from './AtlasSelection';
import { between, keepOnMap, panBy, pinchBy, strayed } from './camera';
import { buildScene, hitTest, prepareAtlas, type PreparedAtlas, type Rect } from './scene';

const OVERSCAN = 0.25;
const ZOOM_STEP = 1.8;
const fetchAtlas = () => loadAtlas(api.atlas);

/** Opened from a playlist, the map is for picking: a tap chooses a track, and only its + adds it. */
function usePicking() {
  const { to } = useLocalSearchParams<{ to?: string }>();
  const { rpc } = useAuth();
  const [maker, setMaker] = useState<PlaylistMaker>();
  useEffect(() => {
    setMaker(undefined);
    if (!to || !rpc) return;
    let wanted = true;
    playlistFor(to).then(found => { if (wanted) setMaker(found); }, () => {});
    return () => { wanted = false; };
  }, [to, rpc]);
  return maker;
}

export default function Atlas() {
  const theme = useAppearance();
  const maker = usePicking();
  const playlist = usePlaylistMaker(maker);
  const name = playlist && (playlist.name.trim() || 'new playlist');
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
    {atlas && size && clear ? <AtlasMap key={`${size.width}x${size.height}`} atlas={atlas} width={size.width} height={size.height} clear={clear} maker={maker} />
      : <View style={styles.notice}><Status loading={!result.error} error={sayUnlessOffline(result.error, 'could not load the atlas.')} retry={result.retry} /></View>}
    {/* the map fades out under the navigation bar instead of stopping at it */}
    <View pointerEvents="none" style={styles.edge}>
      <Svg width="100%" height="100%">
        <Defs><LinearGradient id="atlas-edge" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={theme.background} stopOpacity={1} />
          <Stop offset="1" stopColor={theme.background} stopOpacity={0} />
        </LinearGradient></Defs>
        <Fill width="100%" height="100%" fill="url(#atlas-edge)" />
      </Svg>
    </View>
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
      <Text accessibilityRole="header" aria-level={1} numberOfLines={1} maxFontSizeMultiplier={HEADER_SCALE} style={[styles.title, { color: theme.text, fontSize: (name ? 22 : 28) * theme.scale, textShadowColor: theme.background }]}>{name ? `add to ${name}` : 'atlas'}</Text>
      <Text maxFontSizeMultiplier={HEADER_SCALE} style={{ color: theme.muted, fontSize: 13 * theme.scale, textShadowColor: theme.background, textShadowRadius: 8 }}>
        {name ? 'tap a track to hear it or add it.' : result.data ? atlasSummary(result.data) : 'the catalog, mapped by sound'}
      </Text>
    </View>
  </View>;
}

function AtlasMap({ atlas, width, height, clear, maker }: { atlas: PreparedAtlas; width: number; height: number; clear: { top: number; bottom: number; header: Rect }; maker?: PlaylistMaker }) {
  const theme = useAppearance();
  const opening = () => fitView(atlas.xs, atlas.ys, width, height, { top: clear.top, bottom: clear.bottom + 64 });
  /** the view the map is laid out for; the camera runs ahead of it and it catches up */
  const [drawn, setDrawn] = useState<AtlasView>(opening);
  const [camera] = useState(() => createCamera(drawn, width, height));
  const [selected, setSelected] = useState(-1);
  const state = useRef<{ view: AtlasView; drawn: AtlasView; drawnAt: number; frame: number; glide: number; aim?: AtlasView }>({ view: drawn, drawn, drawnAt: 0, frame: 0, glide: 0 }).current;

  const [sliding, setSliding] = useState(false);

  const draw = useCallback(() => {
    if (state.drawn === state.view) return;
    state.drawn = state.view;
    state.drawnAt = Date.now();
    setDrawn(state.view);
  }, [state]);

  /** the map came to rest */
  const settle = useCallback(() => {
    setSliding(false);
    draw();
  }, [draw]);

  /** look at `view`: the camera goes there now, and the map is laid out again once that shows something new */
  const show = useCallback((view: AtlasView) => {
    state.view = keepOnMap(view, atlas.bounds);
    pointCamera(camera, state.view, width, height);
    setSliding(state.view.zoom === state.drawn.zoom);
    if (strayed(state.drawn, state.view, width, height, OVERSCAN) && Date.now() - state.drawnAt > 80) draw();
  }, [atlas, camera, width, height, state, draw]);

  const moved = useRef(false);
  // the tab bar's inset can land a layout pass late: keep the opening view clear of it until the person moves the map
  useEffect(() => {
    if (moved.current) return;
    show(opening());
    settle();
  }, [atlas, width, height, clear.top, clear.bottom]);

  const [pill, setPill] = useState({ w: 0, h: 0 });
  // labels keep out from under the title chip and the zoom pill
  const keepOut = useMemo(() => [clear.header, { x: width - 12 - pill.w, y: height - clear.bottom - 12 - pill.h, w: pill.w, h: pill.h }], [clear, width, height, pill]);
  const scene = useMemo(() => buildScene(atlas, { width, height, view: drawn, overscan: OVERSCAN, selected, keepOut }), [atlas, width, height, drawn, selected, keepOut]);

  /** follow a finger, at most once a frame */
  const move = useCallback((view: AtlasView) => {
    moved.current = true;
    state.view = view;
    if (!state.frame) state.frame = requestAnimationFrame(() => { state.frame = 0; show(state.view); });
  }, [state, show]);

  const stop = useCallback(() => {
    cancelAnimationFrame(state.glide);
    state.glide = 0;
    state.aim = undefined;
  }, [state]);

  /** run `at` from 0 to 1 over `ms`, then lay the map out where it landed */
  const animate = useCallback((ms: number, at: (t: number) => AtlasView) => {
    stop();
    moved.current = true;
    const start = Date.now();
    const step = () => {
      const t = theme.reduceMotion ? 1 : Math.min(1, (Date.now() - start) / ms);
      show(at(t));
      if (t < 1) state.glide = requestAnimationFrame(step);
      else { stop(); settle(); }
    };
    step();
  }, [theme.reduceMotion, state, show, settle, stop]);

  /** a flung pan keeps going and slows, like a native scroll view */
  const glide = useCallback((vx: number, vy: number) => {
    stop();
    if (theme.reduceMotion || Math.hypot(vx, vy) < 120) return settle();
    let last = Date.now();
    const step = () => {
      const now = Date.now();
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const decay = Math.exp(-dt / 0.33);
      vx *= decay;
      vy *= decay;
      const next = panBy(state.view, vx * dt, vy * dt, width, height);
      show(next);
      // the edge of the catalog stops it
      if (state.view === next && Math.hypot(vx, vy) > 20) state.glide = requestAnimationFrame(step);
      else { stop(); settle(); }
    };
    state.glide = requestAnimationFrame(step);
  }, [width, height, theme.reduceMotion, state, show, settle, stop]);

  /** zoom by `factor` about (x, y); a press while one is easing builds on where that one was heading */
  const zoomAt = useCallback((factor: number, x = width / 2, y = height / 2) => {
    const from = state.view;
    const to = pinchBy(state.aim ?? from, factor, x, y, width, height);
    animate(260, t => between(from, to, t));
    if (state.glide) state.aim = to;
  }, [width, height, state, animate]);

  /** travel to `to` along a path that pulls back on the way */
  const flyTo = useCallback((to: AtlasView) => {
    prefetch(atlas, buildScene(atlas, { width, height, view: to, overscan: 0, selected: -1 }));
    const path = flight(state.view, to);
    animate(Math.min(1100, 300 + path.length * 260), t => t < 1 ? path.at(t * t * (3 - 2 * t)) : to);
  }, [atlas, width, height, state, animate]);

  /** every track, far-off islands included */
  const showWhole = useCallback(() => {
    flyTo(fitView(atlas.xs, atlas.ys, width, height, { top: clear.top, bottom: clear.bottom + 64, whole: true }));
  }, [atlas, width, height, clear.top, clear.bottom, flyTo]);

  const tapAt = useCallback((x: number, y: number) => {
    stop();
    settle();
    // a touch that stopped a glide only stops it, like a scroll view
    if (caught.current) { caught.current = false; return; }
    const at = state.view;
    const hit = hitTest(atlas, buildScene(atlas, { width, height, view: at, overscan: 0, selected: -1, keepOut }), x, y);
    if (hit && 'artist' in hit) return router.push({ pathname: '/u/[handle]', params: { handle: hit.artist.handle || hit.artist.did } });
    setSelected(hit && 'point' in hit ? hit.point : -1);
    const base = Math.min(width, height) * 0.42;
    if (hit && 'place' in hit) {
      const room = Math.min(width, height - clear.top - clear.bottom) * 0.42;
      flyTo({ zoom: clampZoom(Math.max(at.zoom * 1.6, room / (Math.max(0.05, hit.place.r * 1.7) * base))), panX: -hit.place.x, panY: -hit.place.y });
    } else if (hit && 'near' in hit) {
      // too small to make out: go and see it
      flyTo({ zoom: clampZoom(Math.max(at.zoom * 2.4, 1600 / base)), panX: -atlas.xs[hit.near], panY: -atlas.ys[hit.near] });
    }
  }, [atlas, width, height, keepOut, clear.top, clear.bottom, state, settle, flyTo, stop]);

  const caught = useRef(false);
  const pan = useRef({ x: 0, y: 0, at: 0 });
  const pinch = useRef(1);
  const pinching = useRef(false);
  const panGesture = usePanGesture({
    runOnJS: true, maxPointers: 2,
    onBegin: () => { caught.current = !!state.glide; stop(); pan.current = { x: 0, y: 0, at: 0 }; },
    onUpdate: event => {
      const dx = event.translationX - pan.current.x;
      const dy = event.translationY - pan.current.y;
      pan.current = { x: event.translationX, y: event.translationY, at: Date.now() };
      move(panBy(state.view, dx, dy, width, height));
    },
    // a finger held still before lifting reports a stale velocity; it shouldn't fling
    onDeactivate: event => {
      if (pinching.current) return;
      const fresh = Date.now() - pan.current.at < 80;
      glide(fresh ? event.velocityX : 0, fresh ? event.velocityY : 0);
    }
  });
  const pinchGesture = usePinchGesture({
    runOnJS: true,
    onActivate: () => { stop(); pinching.current = true; pinch.current = 1; },
    onUpdate: event => {
      const ds = event.scale / pinch.current;
      pinch.current = event.scale;
      move(pinchBy(state.view, ds, event.focalX, event.focalY, width, height));
    },
    onDeactivate: () => { pinching.current = false; show(state.view); settle(); }
  });
  const doubleTap = useTapGesture({ runOnJS: true, numberOfTaps: 2, maxDistance: 10, onActivate: event => zoomAt(2.6, event.x, event.y) });
  const tap = useTapGesture({ runOnJS: true, maxDistance: 10, onActivate: event => tapAt(event.x, event.y) });
  const taps = useExclusiveGestures(doubleTap, tap);
  // taps wait for a drag or pinch to fail, so a quick flick never lands as a tap
  const gestures = useExclusiveGestures(useSimultaneousGestures(panGesture, pinchGesture), taps);

  useEffect(() => () => { stop(); cancelAnimationFrame(state.frame); }, [state, stop]);
  useEffect(() => {
    if (selected >= 0) AccessibilityInfo.announceForAccessibility(`${atlas.data.points[selected].title}, by ${atlas.data.points[selected].artist}`);
  }, [atlas, selected]);

  return <>
    <GestureDetector gesture={gestures}>
      <View collapsable={false} style={styles.fill} accessible accessibilityLabel="Catalog atlas"
        accessibilityHint="pinch to zoom, drag to move around, and tap a cover to select it">
        <AtlasLayers atlas={atlas} scene={scene} camera={camera} dark={theme.dark} fontFamily={theme.fontFamily} background={theme.background} sliding={sliding} still={theme.reduceMotion} />
      </View>
    </GestureDetector>
    <View pointerEvents="box-none" style={[styles.controls, { bottom: clear.bottom + 12 }]}>
      {selected >= 0 ? <AtlasSelection key={selected} point={atlas.data.points[selected]} maker={maker} onClose={() => setSelected(-1)} />
        : <View style={styles.flex} />}
      <View style={[styles.zoom, glassSurface(theme)]} onLayout={event => {
        const { width: w, height: h } = event.nativeEvent.layout;
        setPill(old => old.w === w && old.h === h ? old : { w, h });
      }}>
        <Round label="Zoom in" onPress={() => zoomAt(ZOOM_STEP)}><Plus size={20} color={theme.text} /></Round>
        <Round label="Zoom out" onPress={() => zoomAt(1 / ZOOM_STEP)}><Minus size={20} color={theme.text} /></Round>
        <Round label="Show the whole map" onPress={showWhole}><CornersOut size={20} color={theme.text} /></Round>
      </View>
    </View>
  </>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  flex: { flex: 1 },
  notice: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  edge: { position: 'absolute', left: 0, right: 0, top: 0, height: 36 },
  header: { position: 'absolute', top: 8, left: 12, alignSelf: 'flex-start', maxWidth: '80%', gap: 2, paddingHorizontal: 12, paddingVertical: 8 },
  chip: { borderRadius: 16, opacity: 0.88 },
  title: { fontWeight: '800', letterSpacing: -0.8, textShadowRadius: 10 },
  controls: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', alignItems: 'flex-end', gap: 10 },
  zoom: { borderRadius: 28, padding: 4, gap: 4 }
});
