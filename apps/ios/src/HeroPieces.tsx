import { Link, type Href } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Image, PixelRatio, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { artworkSources } from '@plyr/next-core/artwork';
import type { PlayContext } from '@plyr/next-core/play-context';
import { useAppearance } from './appearance';
import { Check, Pause as PauseIcon, Play as PlayIcon, Plus } from './icons';
import { usePlayContext } from './playback-context';
import { pressLabel } from '@plyr/next-core/play-context';
import { Text } from './Text';
import { stacked } from './stacked';

/** The page column pads 20 on each side and 16 on top; a hero bleeds past that. */
export const BLEED = 20;
export const TOP = 16;
const CONTROL = 48;

export function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Blurred artwork behind a hero, fading into the page at the top and bottom. */
export function HeroBackdrop({ uri, color, height, under }: { /** headings sit right on it, not on a cover: the artwork is held back so they read over any of it */ under?: 'text'; uri?: string; height: number; /** a plain wash in the artist's chosen color instead of artwork */ color?: string }) {
  const theme = useAppearance();
  height = Math.round(height); // part of a point leaves the artwork a bright line below the fade
  return <View aria-hidden pointerEvents="none" style={[styles.backdrop, { height }]}>
    {uri ? <Backdrop key={uri} uri={uri} opacity={theme.dark ? 0.6 : 0.7} />
      : color ? <View style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity: theme.dark ? 0.45 : 0.35 }]} /> : null}
    {/* 100% so the fade covers a backdrop wider than the window (the queue's bleeds past the page padding) */}
    <Svg style={StyleSheet.absoluteFill} width="100%" height={height}>
      <Defs><LinearGradient id="hero-fade" x1="0" y1="0" x2="0" y2="1">
        <Stop offset={0} stopColor={theme.background} stopOpacity={1} />
        <Stop offset={0.28} stopColor={theme.background} stopOpacity={0} />
        <Stop offset={0.72} stopColor={theme.background} stopOpacity={0.8} />
        <Stop offset={1} stopColor={theme.background} stopOpacity={1} />
      </LinearGradient></Defs>
      {under === 'text' ? <Rect width="100%" height="100%" fill={theme.background} fillOpacity={0.55} /> : null}
      <Rect width="100%" height="100%" fill="url(#hero-fade)" />
    </Svg>
  </View>;
}

/** A small rendition is plenty under a heavy blur; the original is the fallback. */
function Backdrop({ uri, opacity }: { uri: string; opacity: number }) {
  // iOS can't blur bsky's transparent WebP avatars (the blur fails silently), so ask its CDN for a JPEG.
  const opaque = /^https:\/\/cdn\.bsky\.app\//.test(uri) ? uri.replace(/@(webp|png|jpeg)$/i, '') + '@jpeg' : null;
  const sources = opaque ? [opaque, uri] : artworkSources(uri, 160, PixelRatio.get());
  const [index, setIndex] = useState(0);
  if (index >= sources.length) return null;
  return <Image aria-hidden source={{ uri: sources[index] }} blurRadius={40} resizeMode="cover" onError={() => setIndex(index + 1)}
    style={[StyleSheet.absoluteFill, { opacity, transform: [{ scale: 1.3 }] }]} />;
}

export function Chip({ value, label }: { value: string; label?: string }) {
  const theme = useAppearance();
  return <View accessible accessibilityLabel={label ? `${value} ${label}` : value} style={[styles.chip, theme.large && { borderRadius: 22 }, { backgroundColor: theme.raised }]}>
    <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13.5 * theme.scale, fontVariant: ['tabular-nums'] }}>
      <Text style={{ color: theme.text, fontWeight: '700' }}>{value}</Text>{label ? ` ${label}` : null}
    </Text>
  </View>;
}

/** The hero's primary Play, which turns to Pause while its artist, album or playlist is on. */
export function PlayPill({ context, name, start, iconSize }: { context: PlayContext; name: string; start: () => void; iconSize: number }) {
  const theme = useAppearance();
  const { does, press } = usePlayContext(context);
  const Glyph = { play: PlayIcon, pause: PauseIcon, add: Plus, added: Check }[does];
  return <Pill primary testID="hero-play" icon={<Glyph size={iconSize} color={theme.onAccent} flat {...(does === 'play' || does === 'pause' ? { fill: theme.onAccent } : { strokeWidth: 2.6 })} />} label={{ play: 'Play', pause: 'Pause', add: 'add to jam', added: 'in the jam' }[does]}
    accessibilityLabel={pressLabel(does, name)} onPress={() => press(start)} />;
}

export function Pill({ icon, label, accessibilityLabel, onPress, primary, outline, role = 'button', testID }: {
  icon: ReactNode; label: string; accessibilityLabel: string; onPress: () => void; primary?: boolean; outline?: boolean; role?: 'button' | 'link';
  testID?: string;
}) {
  const theme = useAppearance();
  const color = primary ? theme.onAccent : outline ? theme.accent : theme.text;
  return <Pressable accessibilityRole={role} accessibilityLabel={accessibilityLabel} onPress={onPress} testID={testID}
    style={({ pressed }) => [styles.pill, theme.large && [stacked.line, styles.widePill], outline ? { borderWidth: 1.5, borderColor: theme.accent, flexShrink: theme.large ? 0 : 1 } : null,
      { backgroundColor: primary ? theme.accent : outline ? 'transparent' : theme.raised, opacity: pressed ? 0.8 : 1, transform: [{ scale: pressed ? 0.97 : 1 }] }]}>
    {icon}
    <Text numberOfLines={1} adjustsFontSizeToFit={!theme.large} minimumFontScale={0.7} style={{ flexShrink: 1, color, fontFamily: theme.fontFamily, fontSize: 17 * theme.scale, fontWeight: '700', textTransform: 'lowercase' }}>{label}</Text>
  </Pressable>;
}

export function Round({ label, onPress, href, disabled, children }: { label: string; onPress?: () => void; disabled?: boolean; href?: Href; children: ReactNode }) {
  const theme = useAppearance();
  const [pressed, setPressed] = useState(false);
  const control = <Pressable accessibilityRole={href ? 'link' : 'button'} accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={StyleSheet.flatten([styles.round, { backgroundColor: theme.raised, opacity: disabled ? 0.45 : pressed ? 0.8 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] }])}>
    {children}
  </Pressable>;
  return href ? <Link href={href} asChild>{control}</Link> : control;
}

const styles = StyleSheet.create({
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, overflow: 'hidden' },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  pill: { flex: 1, minHeight: CONTROL, paddingHorizontal: 14, borderRadius: CONTROL / 2, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  // large words take a line of the hero's controls each, and the round buttons share the next one
  widePill: { paddingVertical: 8 },
  round: { width: CONTROL, height: CONTROL, borderRadius: CONTROL / 2, alignItems: 'center', justifyContent: 'center' },
});
