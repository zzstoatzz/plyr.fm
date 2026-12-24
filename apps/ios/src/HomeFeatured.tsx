import { useBlocked } from './moderation/blocking';
import { Link } from 'expo-router';
import { useEffect, useState } from 'react';
import { Image, PixelRatio, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { api } from './api-client';
import { type Track } from '@plyr/next-core/api';
import { useAppearance } from './appearance';
import { displayUrl, trackArtwork } from '@plyr/next-core/artwork';
import { Cover, type Play } from './CatalogPieces';
import { Action } from './controls';
import { compactCount, distinctTracks, formatDuration, rankedArtists, weekNumber } from './home-state';
import { artistContext } from '@plyr/next-core/play-context';
import { Play as PlayIcon, Shuffle } from './icons';
import { usePlayContext } from './playback-context';
import { useBareDrawing } from './icon-packs/worn';
import { PauseGlyph } from './PlayerGlyph';
import { cardSurface } from './materials';
import { Prose, Text } from './Text';
import { useWidth } from './use-width';

type Featured = { status: 'loading' } | { status: 'empty' } | { status: 'ready'; tracks: Track[] };

let daily: { day: string; load: Promise<Track[]> } | undefined;

async function loadFeatured(): Promise<Track[]> {
  const liked = (await api.chart('all_time', 50, undefined, { excludeAiArtists: true })).data.map(({ track }) => track);
  const ranked = rankedArtists(liked);
  if (!ranked.length) return [];
  const start = weekNumber() % ranked.length;
  let fallback: Track[] = [];
  // a week is better spent on an artist with a few tracks to sit with; try the next ones in turn
  for (let step = 0; step < Math.min(4, ranked.length); step++) {
    const did = ranked[(start + step) % ranked.length];
    const tracks = distinctTracks((await api.tracks({ artist_did: did, limit: 12 })).data);
    if (tracks.length >= 3) return tracks;
    if (!fallback.length) fallback = tracks;
  }
  return fallback;
}

/** The artist of the week, read once per page load and week. */
export function useFeaturedArtist(): Featured {
  const [state, setState] = useState<Featured>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    const day = new Date().toDateString();
    if (!daily || daily.day !== day) daily = { day, load: loadFeatured() };
    const load = daily.load;
    load.then(tracks => { if (live) setState(tracks.length ? { status: 'ready', tracks } : { status: 'empty' }); },
      () => { if (daily?.load === load) daily = undefined; if (live) setState({ status: 'empty' }); });
    return () => { live = false; };
  }, []);
  const blocked = useBlocked();
  return state.status === 'ready' && blocked.has(state.tracks[0].artist.did) ? { status: 'empty' } : state;
}

function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const TILES = 5;
const WALL = 16;
const COPY_WIDTH = 460;
const STRIP = 120;
const GAP = 14;

export function HomeFeatured({ featured, onPlay }: { featured: Featured; onPlay: Play }) {
  const theme = useAppearance();
  const bare = useBareDrawing('play');
  const { pause: playing, press } = usePlayContext(artistContext(featured.status === 'ready' ? featured.tracks[0].artist.did : ''));
  const { width, ref, onLayout } = useWidth();
  if (featured.status === 'empty') return null;
  const tile = width ? Math.floor((width - GAP * (TILES - 1)) / TILES) : 0;
  const card = [cardSurface(theme), styles.card];
  if (featured.status === 'loading') return <View testID="home-featured" accessibilityRole="progressbar" accessibilityLabel="loading artist of the week" style={card}>
    <View style={styles.head}>
      <View style={{ width: 88, height: 88, borderRadius: 44, backgroundColor: theme.raised }} />
      <View style={{ flex: 1, gap: 10 }}>
        <View style={{ width: 110, height: 12, borderRadius: 6, backgroundColor: theme.raised }} />
        <View style={{ width: '45%', height: 28, borderRadius: 8, backgroundColor: theme.raised }} />
      </View>
    </View>
    <View ref={ref} onLayout={onLayout} style={styles.strip}>
      {tile > 0 && Array.from({ length: TILES }, (_, index) => <View key={index} style={{ width: tile, height: tile, borderRadius: 10, backgroundColor: theme.raised }} />)}
    </View>
  </View>;
  const { tracks } = featured;
  const artist = tracks[0].artist;
  const name = artist.profile.display_name || artist.profile.handle;
  const profile = { pathname: '/u/[handle]' as const, params: { handle: artist.profile.handle || artist.did } };
  const art = [...new Set(tracks.map(track => trackArtwork(track)).filter((uri): uri is string => !!uri && uri !== artist.profile.avatar_url))];
  const total = tracks.reduce((sum, track) => sum + (track.metadata.duration_seconds ?? 0), 0);
  const wall = art.length ? Array.from({ length: WALL }, (_, index) => art[index % art.length]) : [];
  const fade = theme.background;
  // Too narrow for covers beside the copy (e.g. the queue panel is docked): the covers run along the top instead.
  const stacked = width > 0 && width < COPY_WIDTH + 200;
  const copyWidth = stacked ? width : COPY_WIDTH;
  const gradient = stacked ? { x1: 0, y1: STRIP - 70, x2: 0, y2: STRIP } : { x1: 0, y1: 0, x2: COPY_WIDTH + 260, y2: 0 };
  return <View testID="home-featured" ref={ref} onLayout={onLayout} style={[styles.wallCard, { backgroundColor: fade }]}>
    {wall.length ? <View aria-hidden pointerEvents="none" style={[styles.wall, stacked ? { left: -40, top: STRIP - 2 * 150 - 30 } : { left: COPY_WIDTH - 40 }]}>
      {wall.map((uri, index) => <Image key={index} source={{ uri: displayUrl(uri, 200, PixelRatio.get()) }} resizeMode="cover" style={[styles.tile, { backgroundColor: theme.raised }]} />)}
    </View> : artist.profile.avatar_url ? <Image aria-hidden source={{ uri: displayUrl(artist.profile.avatar_url, 320, 1) }} blurRadius={60} resizeMode="cover" style={[StyleSheet.absoluteFill, { opacity: theme.dark ? 0.22 : 0.16 }]} /> : null}
    <Svg aria-hidden pointerEvents="none" style={StyleSheet.absoluteFill} width="100%" height="100%">
      <Defs><LinearGradient id="featured-fade" gradientUnits="userSpaceOnUse" {...gradient}>
        <Stop offset={stacked ? 0 : COPY_WIDTH / (COPY_WIDTH + 260)} stopColor={fade} stopOpacity={stacked ? 0 : 1} />
        <Stop offset={1} stopColor={fade} stopOpacity={stacked ? 1 : 0} />
      </LinearGradient></Defs>
      <Rect width="100%" height="100%" fill="url(#featured-fade)" />
    </Svg>
    <View style={[styles.copy, { maxWidth: copyWidth }, stacked && wall.length ? { paddingTop: STRIP - 20 } : undefined]}>
      <Link href={profile} asChild><Pressable accessibilityRole="link" accessibilityLabel={`${name}, artist of the week`} style={styles.byline}>
        <Cover uri={artist.profile.avatar_url} size={36} round />
        <Text style={{ color: theme.accent, fontSize: 12.5 * theme.scale, fontWeight: '700', letterSpacing: 0.4 }}>artist of the week</Text>
      </Pressable></Link>
      <Link href={profile} asChild><Pressable accessibilityRole="link" style={styles.name}>
        {({ hovered }: { pressed: boolean; hovered?: boolean }) => <Text accessibilityRole="header" aria-level={2} numberOfLines={2}
          style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: (stacked ? 34 : 44) * theme.scale, lineHeight: (stacked ? 38 : 48) * theme.scale, fontWeight: '800', letterSpacing: -1.2, textDecorationLine: hovered ? 'underline' : 'none' }}>{name}</Text>}
      </Pressable></Link>
      {artist.profile.bio ? <Prose links numberOfLines={2} style={{ fontSize: 14.5 * theme.scale, lineHeight: 21 * theme.scale }}>{artist.profile.bio}</Prose> : null}
      <View style={styles.play}>
        <Pressable accessibilityRole="button" accessibilityLabel={playing ? `Pause ${name}` : `Play ${tracks.length === 1 ? '' : 'all '}${tracks.length} by ${name}`}
          testID="hero-play" onPress={() => press(() => onPlay(tracks[0], tracks, name))} style={[styles.bigPlay, { backgroundColor: bare ? 'transparent' : theme.accent }]}>
          {playing ? <PauseGlyph size={bare ? 34 : 22} color={theme.onAccent} /> : <PlayIcon size={bare ? 34 : 22} color={theme.onAccent} fill={theme.onAccent} />}
        </Pressable>
        {tracks.length > 1 && <Pressable accessibilityRole="button" accessibilityLabel={`Shuffle ${name}`} onPress={() => { const order = shuffled(tracks); onPlay(order[0], order, name); }} style={[styles.shuffle, { borderColor: theme.border }]}>
          <Shuffle size={18} color={theme.text} />
        </Pressable>}
        <Text style={{ color: theme.faint, fontSize: 13 * theme.scale, fontVariant: ['tabular-nums'] }}>{tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}{total ? ` · ${formatDuration(total)}` : ''}</Text>
      </View>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, overflow: 'hidden', padding: 22, gap: 18 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 18, rowGap: 14 },
  title: { flex: 1, minWidth: 220, gap: 2 },
  name: { alignSelf: 'flex-start', maxWidth: '100%' },
  actions: { flexDirection: 'row', gap: 8 },
  strip: { flexDirection: 'row', gap: GAP, minHeight: 1 },
  wallCard: { borderRadius: 18, overflow: 'hidden', minHeight: 300, justifyContent: 'center' },
  wall: { position: 'absolute', top: -60, right: -60, width: 4 * 200 + 3 * 6, flexDirection: 'row', flexWrap: 'wrap', gap: 6, transform: [{ rotate: '-4deg' }] },
  tile: { width: 200, height: 150, borderRadius: 8 },
  copy: { paddingHorizontal: 32, paddingVertical: 28, gap: 6 },
  byline: { flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'flex-start', minHeight: 44 },
  play: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10 },
  bigPlay: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
  shuffle: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
