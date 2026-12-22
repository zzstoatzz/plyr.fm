import { memo, useMemo, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import Svg, { G, Path, Text as SvgText } from 'react-native-svg';
import { artworkSources } from '@plyr/next-core/artwork';
import { rgba } from '@plyr/next-core/atlas/palette';
import { pngUrl } from '@plyr/next-core/atlas/png';
import { hueStep, HUES, oklch } from '@plyr/next-core/atlas/sky';
import type { AtlasArtist } from '@plyr/next-core/atlas/types';
import { Text } from '../Text';
import { atlasFog, type PreparedAtlas, type Scene } from './scene';

const FOG = 256;
const degrees = (step: number) => (step / HUES) * 360;
const beadColor = (step: number, dark: boolean) => rgba(dark ? oklch(0.74, 0.11, degrees(step)) : oklch(0.6, 0.15, degrees(step)), 1);
const shineColor = (step: number) => rgba(oklch(0.88, 0.07, degrees(step)), 1);
const tileColor = (step: number, dark: boolean) => rgba(dark ? oklch(0.44, 0.105, degrees(step)) : oklch(0.78, 0.105, degrees(step)), 1);

/** The drawn map for one committed view. Pinches and pans move it whole; it is drawn again when they settle. */
export const AtlasLayers = memo(function AtlasLayers({ atlas, scene, dark, fontFamily, background }: { atlas: PreparedAtlas; scene: Scene; dark: boolean; fontFamily?: string; background: string }) {
  const { width: W, height: H, overscan } = scene.frame;
  const ox = W * overscan;
  const oy = H * overscan;
  const light = useMemo(() => {
    const { x, y, size, pixels, rgba: values } = atlasFog(atlas, dark);
    return { x, y, size, uri: pngUrl(values, pixels, pixels) };
  }, [atlas, dark]);
  const fogScale = light.size * scene.scale / FOG;
  const { selection } = scene;
  const picked = selection && atlas.data.points[selection.i];
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    <Image source={{ uri: light.uri }} fadeDuration={0} style={[styles.fog, {
      opacity: (dark ? 0.44 : 0.62) * scene.fogAlpha,
      transform: [{ translateX: scene.cx + light.x * scene.scale }, { translateY: scene.cy + light.y * scene.scale }, { scale: fogScale }]
    }]} />
    <Svg width={W + 2 * ox} height={H + 2 * oy} viewBox={`${-ox} ${-oy} ${W + 2 * ox} ${H + 2 * oy}`} style={{ position: 'absolute', left: -ox, top: -oy }}>
      {scene.beads.map(b => <G key={b.key} fill="none" strokeLinecap="round">
        <Path d={b.d} stroke={beadColor(b.hue, dark)} strokeOpacity={0.86} strokeWidth={b.width} />
        {dark && !!b.shine && <Path d={b.shine} stroke={shineColor(b.hue)} strokeOpacity={0.55} strokeWidth={b.width * 0.42} />}
      </G>)}
      {scene.blanks.map(b => <G key={b.hue}>
        <Path d={b.tiles} fill={tileColor(b.hue, dark)} />
        <Path d={b.notes} fill={dark ? '#fff' : '#000'} fillOpacity={dark ? 0.5 : 0.4} />
      </G>)}
    </Svg>
    {scene.covers.map(c => <TrackCover key={c.i} uri={atlas.data.points[c.i].thumb} x={c.x} y={c.y} half={c.half} color={tileColor(atlas.hues[c.i], dark)} />)}
    {scene.faces.map(f => <Face key={atlas.people[f.i].did} artist={atlas.people[f.i]} x={f.x} y={f.y} r={f.half} dark={dark} fontFamily={fontFamily} />)}
    {selection && picked && <>
      <Svg width={W} height={H} style={styles.over}>
        <Path d={selection.links} stroke={beadColor(atlas.hues[selection.i], dark)} strokeOpacity={0.55} strokeWidth={1.25} fill="none" />
      </Svg>
      <View style={{ position: 'absolute', left: selection.x - selection.half - 2.5, top: selection.y - selection.half - 2.5, width: selection.half * 2 + 5, height: selection.half * 2 + 5, borderRadius: selection.half * 0.4 + 2.5, backgroundColor: dark ? '#fff' : '#111' }} />
      <TrackCover uri={picked.thumb} x={selection.x} y={selection.y} half={selection.half} color={tileColor(atlas.hues[selection.i], dark)} />
    </>}
    <Svg width={W} height={H} style={styles.over}>
      {scene.labels.map(l => {
        const words = { x: l.x, y: l.y, fontSize: l.size, fontWeight: l.weight, fontFamily, textAnchor: 'middle', alignmentBaseline: 'middle' } as const;
        const ink = l.hue === undefined ? (dark ? '#fff' : '#111') : rgba(dark ? oklch(0.95, 0.035, degrees(l.hue)) : oklch(0.3, 0.07, degrees(l.hue)), 1);
        return <G key={l.key} opacity={l.alpha}>
          <SvgText {...words} stroke={background} strokeWidth={3.5} strokeLinejoin="round" strokeOpacity={0.75} fill={background}>{l.text}</SvgText>
          <SvgText {...words} fill={ink}>{l.text}</SvgText>
        </G>;
      })}
    </Svg>
  </View>;
});

/** a track's cover over the colour of its place, which shows while the picture loads or when it's gone */
const TrackCover = memo(function TrackCover({ uri, x, y, half, color }: { uri: string; x: number; y: number; half: number; color: string }) {
  const [failed, setFailed] = useState(0);
  // two sizes, so walking in only asks for a cover again once
  const source = uri ? artworkSources(uri, half > 20 ? 60 : 32, 3)[failed] : undefined;
  const box = { position: 'absolute' as const, left: x - half, top: y - half, width: half * 2, height: half * 2, borderRadius: half * 0.4, backgroundColor: color };
  return source ? <Image source={{ uri: source }} fadeDuration={0} accessibilityIgnoresInvertColors onError={() => setFailed(count => count + 1)} style={box} /> : <View style={box} />;
});

/** an artist's face, or a disk with their initial while it loads or when they have none */
const Face = memo(function Face({ artist, x, y, r, dark, fontFamily }: { artist: AtlasArtist; x: number; y: number; r: number; dark: boolean; fontFamily?: string }) {
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(0);
  const source = artist.avatar ? artworkSources(artist.avatar, 32, 3)[failed] : undefined;
  const box = { position: 'absolute' as const, left: x - r, top: y - r, width: 2 * r, height: 2 * r, borderRadius: r };
  return <>
    {!shown && <View style={[box, styles.disk, { backgroundColor: beadColor(hueStep(artist.cx, artist.cy), dark) }]}>
      {r >= 5 && <Text style={{ color: dark ? '#0a0a0a' : '#fff', fontSize: Math.round(r * 0.95), fontWeight: '600', fontFamily }}>
        {(artist.name || artist.handle || '?').charAt(0).toLowerCase()}
      </Text>}
    </View>}
    {source && <Image source={{ uri: source }} fadeDuration={0} style={box} accessibilityIgnoresInvertColors
      onLoad={() => setShown(true)} onError={() => setFailed(count => count + 1)} />}
  </>;
});

const styles = StyleSheet.create({
  fog: { position: 'absolute', left: 0, top: 0, width: FOG, height: FOG, transformOrigin: 'left top' },
  over: { position: 'absolute', left: 0, top: 0 },
  disk: { alignItems: 'center', justifyContent: 'center' }
});
