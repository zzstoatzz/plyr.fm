import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Image, StyleSheet, View } from 'react-native';
import Svg, { G, Path, Text as SvgText } from 'react-native-svg';
import { artworkSources } from '@plyr/next-core/artwork';
import { rgba } from '@plyr/next-core/atlas/palette';
import { pngUrl } from '@plyr/next-core/atlas/png';
import { hueStep, HUES, oklch } from '@plyr/next-core/atlas/sky';
import type { AtlasView } from '@plyr/next-core/atlas/view';
import { Text } from '../Text';
import { atlasFog, project, raised, STOPS, type Label, type PreparedAtlas, type Scene } from './scene';

const note = require('../../assets/atlas-note.png');
/** points per map unit in the world everything on the map is laid out in; the camera scales that world to the screen */
const UNIT = 400;
/** every cover is laid out this wide, the widest one is ever drawn, and scaled down from there */
const BOX = 120;
/** widths a cover's picture is decoded at, so a small one is sharp without costing what a big one does */
const PICTURES = [18, 36, 68, BOX];
const FOG = 256;
const zooms = STOPS.map(scale => scale / UNIT);

/** `scale` would scale depth too, and iOS then draws the whole map at its small size and stretches it */
const flat = <T,>(by: T) => [{ scaleX: by }, { scaleY: by }] as const;

const degrees = (step: number) => (step / HUES) * 360;
const beadColor = (step: number, dark: boolean) => rgba(dark ? oklch(0.74, 0.11, degrees(step)) : oklch(0.6, 0.15, degrees(step)), 1);
const shineColor = (step: number) => rgba(oklch(0.88, 0.07, degrees(step)), 1);
const tileColor = (step: number, dark: boolean) => rgba(dark ? oklch(0.44, 0.105, degrees(step)) : oklch(0.78, 0.105, degrees(step)), 1);

/** Where the camera is, on the native side: moving it moves the map without drawing anything again. */
export interface Camera { x: Animated.Value; y: Animated.Value; s: Animated.Value; /** what `s` was last set to */ at: number; /** keeps words one size as the world scales */ upright: ReturnType<typeof Animated.divide> }

const placed = (view: AtlasView, width: number, height: number) => {
  const { cx, cy, scale } = project({ width, height, view });
  return { x: cx, y: cy, s: scale / UNIT };
};
export function createCamera(view: AtlasView, width: number, height: number): Camera {
  const at = placed(view, width, height);
  const s = new Animated.Value(at.s, { useNativeDriver: true });
  return { x: new Animated.Value(at.x, { useNativeDriver: true }), y: new Animated.Value(at.y, { useNativeDriver: true }), s, at: at.s, upright: Animated.divide(1, s) };
}
export function pointCamera(camera: Camera, view: AtlasView, width: number, height: number) {
  const at = placed(view, width, height);
  camera.x.setValue(at.x);
  camera.y.setValue(at.y);
  // every cover's size follows the zoom, so a pan leaves it alone
  if (at.s === camera.at) return;
  camera.at = at.s;
  camera.s.setValue(at.s);
}

/** which of PICTURES covers a node this big */
const sharpness = (half: number) => PICTURES.findIndex(width => width >= Math.min(BOX, half * 2));
const picture = (uri: string, sharp: number) => artworkSources(uri, PICTURES[sharp], 3);

/** start loading the covers a scene will show, while the map is still on its way there */
export function prefetch(atlas: PreparedAtlas, scene: Scene) {
  for (const i of scene.tiles) {
    const { thumb } = atlas.data.points[i];
    if (thumb) void Image.prefetch(picture(thumb, sharpness(scene.half[i]))[0]).catch(() => {});
  }
}

/** The map, laid out once per track in a world the camera moves. A new `scene` only changes what's out there. */
export const AtlasLayers = memo(function AtlasLayers({ atlas, scene, camera, dark, fontFamily, background, sliding, still }: { atlas: PreparedAtlas; scene: Scene; camera: Camera; dark: boolean; fontFamily?: string; background: string; /** the map is being dragged, not zoomed */ sliding: boolean; /** no fading, for reduced motion */ still: boolean }) {
  const { width: W, height: H, overscan, selected } = scene.frame;
  const ox = W * overscan;
  const oy = H * overscan;
  const light = useMemo(() => {
    const { x, y, size, pixels, rgba: values } = atlasFog(atlas, dark);
    return { x, y, size, uri: pngUrl(values, pixels, pixels) };
  }, [atlas, dark]);
  const fogAlpha = useMemo(() => {
    const full = dark ? 0.44 : 0.62;
    return camera.s.interpolate({ inputRange: [800 / UNIT, 3400 / UNIT], outputRange: [full, full * 0.3], extrapolate: 'clamp' });
  }, [camera, dark]);
  const points = atlas.data.points;
  // While the map only slides, iOS moves one flattened picture of it rather than every cover. That picture has to stay under
  // 2.5 screens, so it's cut to the area laid out, which lines up for as long as the zoom doesn't change.
  const cut = sliding && { left: -scene.cx - ox, top: -scene.cy - oy, width: W + 2 * ox, height: H + 2 * oy, overflow: 'hidden' as const };
  const origin = sliding && { left: scene.cx + ox, top: scene.cy + oy };
  const zoomed = { transform: [...flat(camera.s)] };
  return <Animated.View pointerEvents="none" style={[styles.origin, { transform: [{ translateX: camera.x }, { translateY: camera.y }] }]}>
    <Animated.View style={[styles.origin, zoomed]}>
      <Animated.Image source={{ uri: light.uri }} fadeDuration={0} style={[styles.fog, {
        opacity: fogAlpha, transform: [{ translateX: light.x * UNIT }, { translateY: light.y * UNIT }, ...flat(light.size * UNIT / FOG)]
      }]} />
    </Animated.View>
    <View collapsable={false} shouldRasterizeIOS={sliding} style={[styles.origin, cut]}>
      <Animated.View style={[styles.origin, zoomed, origin]}>
        {/* specks are too many to size one by one, so they're one drawing, made again as the zoom moves on */}
        <View style={[styles.drawing, { transform: [...flat(UNIT / scene.scale), { translateX: -scene.cx - ox }, { translateY: -scene.cy - oy }] }]}>
          <Svg width={W + 2 * ox} height={H + 2 * oy} viewBox={`${-ox} ${-oy} ${W + 2 * ox} ${H + 2 * oy}`}>
            {scene.beads.map(b => <G key={b.key} fill="none" strokeLinecap="round">
              <Path d={b.d} stroke={beadColor(b.hue, dark)} strokeOpacity={0.86} strokeWidth={b.width} />
              {dark && !!b.shine && <Path d={b.shine} stroke={shineColor(b.hue)} strokeOpacity={0.55} strokeWidth={b.width * 0.42} />}
            </G>)}
            {scene.links && <Path d={scene.links.d} stroke={beadColor(scene.links.hue, dark)} strokeOpacity={0.55} strokeWidth={1.25} fill="none" />}
          </Svg>
        </View>
        {scene.tiles.map(i => <Tile key={i} atlas={atlas} i={i} camera={camera} sharp={sharpness(scene.half[i])} dark={dark} picked={i === selected} />)}
        {scene.faces.map(i => <Face key={i} atlas={atlas} i={i} camera={camera} dark={dark} fontFamily={fontFamily} />)}
        {scene.labels.map(l => <Words key={l.key} label={l} title={l.under === undefined ? undefined : points[l.under].title} atlas={atlas} camera={camera} picked={l.under === selected} dark={dark} fontFamily={fontFamily} background={background} still={still} />)}
      </Animated.View>
    </View>
  </Animated.View>;
});

/** a node's half-width in world points, wherever the camera is */
function useHalf(atlas: PreparedAtlas, i: number, camera: Camera, picked = false) {
  return useMemo(() => camera.s.interpolate({
    inputRange: zooms, extrapolate: 'clamp',
    outputRange: STOPS.map((scale, k) => UNIT * (picked ? raised(atlas.sizes[k][i] * scale) / scale : atlas.sizes[k][i]))
  }), [atlas, i, camera, picked]);
}

function useNode(atlas: PreparedAtlas, i: number, camera: Camera, picked = false) {
  const half = useHalf(atlas, i, camera, picked);
  return useMemo(() => ({
    left: atlas.field.x[i] * UNIT - BOX / 2, top: atlas.field.y[i] * UNIT - BOX / 2, zIndex: picked ? 1 : 0,
    transform: [...flat(Animated.multiply(half, 2 / BOX))]
  }), [atlas, i, half, picked]);
}

/** A track: its cover over the colour of its place, or a note on that colour when it has no art. */
const Tile = memo(function Tile({ atlas, i, camera, sharp, dark, picked }: { atlas: PreparedAtlas; i: number; camera: Camera; sharp: number; dark: boolean; picked: boolean }) {
  const node = useNode(atlas, i, camera, picked);
  const { thumb } = atlas.data.points[i];
  const [failed, setFailed] = useState(false);
  return <Animated.View style={[styles.tile, { backgroundColor: tileColor(atlas.hues[i], dark) }, node]}>
    {picked && <View style={[styles.ring, { borderColor: dark ? '#fff' : '#111' }]} />}
    {thumb && !failed ? <Picture uri={thumb} sharp={sharp} onFail={() => setFailed(true)} />
      : <Image source={note} fadeDuration={0} tintColor={dark ? '#fff' : '#000'} style={[styles.whole, { opacity: dark ? 0.5 : 0.4 }]} />}
  </Animated.View>;
});

/** a cover at the sharpness it's drawn at; the last one stays up until the next has loaded */
function Picture({ uri, sharp, onFail }: { uri: string; sharp: number; onFail: () => void }) {
  const [shown, setShown] = useState(sharp);
  const [misses, setMisses] = useState(0);
  const missed = () => {
    if (misses + 1 < picture(uri, sharp).length) setMisses(misses + 1);
    else onFail();
  };
  return <>{(shown === sharp ? [sharp] : [shown, sharp]).map(step => {
    const width = PICTURES[step];
    const sources = picture(uri, step);
    return <Image key={step} source={{ uri: sources[Math.min(misses, sources.length - 1)] }} fadeDuration={0} accessibilityIgnoresInvertColors
      onLoad={step === sharp ? () => setShown(step) : undefined} onError={step === sharp ? missed : undefined}
      style={[styles.picture, { width, height: width, borderRadius: width * 0.2, transform: [...flat(BOX / width)] }]} />;
  })}</>;
}

/** an artist's face, or a disk with their initial while it loads or when they have none */
const Face = memo(function Face({ atlas, i, camera, dark, fontFamily }: { atlas: PreparedAtlas; i: number; camera: Camera; dark: boolean; fontFamily?: string }) {
  const node = useNode(atlas, i, camera);
  const artist = atlas.people[i - atlas.data.points.length];
  const [failed, setFailed] = useState(0);
  const source = artist.avatar ? artworkSources(artist.avatar, 32, 3)[failed] : undefined;
  return <Animated.View style={[styles.face, { backgroundColor: beadColor(hueStep(artist.cx, artist.cy), dark) }, node]}>
    <Text style={{ color: dark ? '#0a0a0a' : '#fff', fontSize: BOX * 0.47, fontWeight: '600', fontFamily }}>{(artist.name || artist.handle || '?').charAt(0).toLowerCase()}</Text>
    {source && <Image source={{ uri: source }} fadeDuration={0} accessibilityIgnoresInvertColors onError={() => setFailed(count => count + 1)} style={[styles.whole, styles.round]} />}
  </Animated.View>;
});

/** a place's name, or a title under its cover: always upright size, fading in rather than popping up */
function Words({ label: l, title, atlas, camera, picked, dark, fontFamily, background, still }: { label: Label; title?: string; atlas: PreparedAtlas; camera: Camera; picked: boolean; dark: boolean; fontFamily?: string; background: string; still: boolean }) {
  const half = useHalf(atlas, l.under ?? 0, camera, picked);
  const shown = useRef(new Animated.Value(still ? l.alpha : 0)).current;
  useEffect(() => {
    Animated.timing(shown, { toValue: l.alpha, duration: still ? 0 : 160, useNativeDriver: true, isInteraction: false }).start();
  }, [shown, l.alpha, still]);
  const width = Math.ceil(l.text.length * l.size * 0.8) + 16;
  const height = Math.ceil(l.size * 1.6) + 6;
  const words = { x: width / 2, y: height / 2, fontSize: l.size, fontWeight: l.weight, fontFamily, textAnchor: 'middle', alignmentBaseline: 'middle' } as const;
  const ink = l.hue === undefined ? (dark ? '#fff' : '#111') : rgba(dark ? oklch(0.95, 0.035, degrees(l.hue)) : oklch(0.3, 0.07, degrees(l.hue)), 1);
  return <Animated.View accessibilityLabel={title} style={[styles.spot, { left: l.x * UNIT, top: l.y * UNIT, opacity: shown }, {
    transform: l.under === undefined ? [...flat(camera.upright)] : [{ translateY: half }, ...flat(camera.upright)]
  }]}>
    <Svg width={width} height={height} style={{ position: 'absolute', left: -width / 2, top: l.dy - height / 2 }}>
      <SvgText {...words} stroke={background} strokeWidth={3.5} strokeLinejoin="round" strokeOpacity={0.75} fill={background}>{l.text}</SvgText>
      <SvgText {...words} fill={ink}>{l.text}</SvgText>
    </Svg>
  </Animated.View>;
}

const styles = StyleSheet.create({
  // no size of its own: everything on it hangs off the map's origin
  origin: { position: 'absolute', left: 0, top: 0, width: 0, height: 0 },
  drawing: { position: 'absolute', left: 0, top: 0, transformOrigin: 'left top' },
  fog: { position: 'absolute', left: 0, top: 0, width: FOG, height: FOG, transformOrigin: 'left top' },
  spot: { position: 'absolute', width: 0, height: 0, zIndex: 2 },
  tile: { position: 'absolute', width: BOX, height: BOX, borderRadius: BOX * 0.2 },
  ring: { position: 'absolute', left: -5, top: -5, right: -5, bottom: -5, borderWidth: 5, borderRadius: BOX * 0.2 + 5 },
  face: { position: 'absolute', width: BOX, height: BOX, borderRadius: BOX / 2, alignItems: 'center', justifyContent: 'center' },
  whole: { position: 'absolute', left: 0, top: 0, width: BOX, height: BOX },
  picture: { position: 'absolute', left: 0, top: 0, transformOrigin: 'left top' },
  round: { borderRadius: BOX / 2 }
});
