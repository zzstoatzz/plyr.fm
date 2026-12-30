import { Link, type Href } from 'expo-router';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import type { ListSummary, Track } from '@plyr/next-core/api';
import { collectionArtwork, trackArtwork } from '@plyr/next-core/artwork';
import { catalogDuration } from '@plyr/next-core/catalog/owned';
import { pressLabel, tracksContext } from '@plyr/next-core/play-context';
import { stacked } from './stacked';
import { useAppearance } from './appearance';
import { everyonesPreview, ownerName } from '@plyr/next-core/collections/everyones-playlists';
import { api } from './api-client';
import { Cover, trackCount, useResource, type Play } from './CatalogPieces';
import { shuffled } from './HeroPieces';
import { CaretRight, Check, Heart, Lock, Pause, Play as PlayIcon, Plus, Shuffle, UploadSimple } from './icons';
import { spacePlaylists } from './collections/only-you';
import { useInJam, usePlayContext } from './playback-context';
import { Text } from './Text';

const TILE = 72;

function Mosaic({ covers, liked = false, glyph = true }: { covers: string[]; liked?: boolean; glyph?: boolean }) {
  const theme = useAppearance();
  const half = TILE / 2;
  return <View aria-hidden style={[styles.mosaic, { backgroundColor: theme.raised }]}>
    {covers.length === 4
      ? <View style={styles.quad}>{covers.map(uri => <Cover key={uri} uri={uri} size={half} radius={0} />)}</View>
      : covers[0] ? <Cover uri={covers[0]} size={TILE} radius={0} /> : null}
    {liked && covers.length ? <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.45)' }]} /> : null}
    {liked || (glyph && !covers.length) ? <View style={[StyleSheet.absoluteFill, styles.center]}>
      {liked ? <Heart size={28} weight="fill" color={theme.accent} /> : <UploadSimple size={26} color={theme.faint} />}
    </View> : null}
  </View>;
}

/** Liked tracks or your uploads, collapsed to one tile: open it for the list, or play and shuffle from here. */
export function PinnedCollection({ title, href, tracks, failed, liked = false, onPlay }: {
  title: string; href: Href; tracks: Track[] | undefined; failed?: boolean; liked?: boolean; onPlay: Play;
}) {
  const theme = useAppearance();
  const list = tracks ?? [];
  const { does, press } = usePlayContext(tracksContext(list));
  const inJam = useInJam();
  const seconds = list.reduce((total, track) => total + (track.metadata.duration_seconds ?? 0), 0);
  const summary = failed ? 'could not load' : !tracks ? 'loading…' : !list.length ? 'nothing yet'
    : `${trackCount(list.length)}${seconds ? ' · ' + catalogDuration(seconds) : ''}`;
  const Glyph = { play: PlayIcon, pause: Pause, add: Plus, added: Check }[does];
  return <View style={[styles.tile, theme.large && styles.stackedTile, { backgroundColor: theme.surface, borderColor: theme.line }]}>
    <Link href={href} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={`open ${title}`} style={StyleSheet.flatten([styles.open, theme.large && [stacked.row, stacked.tall]])}>
        <Mosaic covers={[...new Set(list.flatMap(track => trackArtwork(track) ?? []))].slice(0, 4)} liked={liked} />
        <View style={[styles.text, theme.large && stacked.words]}>
          <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 18 * theme.scale, fontWeight: '700' }}>{title}</Text>
          <Text numberOfLines={2} style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale }}>{summary}</Text>
        </View>
      </Pressable>
    </Link>
    <Pressable accessibilityRole="button" accessibilityLabel={pressLabel(does, title)} disabled={!list.length}
      onPress={() => press(() => onPlay(list[0], list, title))}
      style={({ pressed }) => [styles.round, theme.large && [styles.corner, { right: inJam ? 12 : 64 }], { backgroundColor: theme.accent, opacity: !list.length ? 0.45 : pressed ? 0.8 : 1 }]}>
      <Glyph size={20} weight="fill" color={theme.onAccent} flat />
    </Pressable>
    {!inJam && <Pressable accessibilityRole="button" accessibilityLabel={`Shuffle ${title}`} disabled={list.length < 2}
      onPress={() => { const order = shuffled(list); onPlay(order[0], order, title); }}
      style={({ pressed }) => [styles.round, theme.large && styles.corner, { backgroundColor: theme.raised, opacity: list.length < 2 ? 0.45 : pressed ? 0.8 : 1 }]}>
      <Shuffle size={20} color={theme.text} />
    </Pressable>}
  </View>;
}

/** The way to everyone's playlists, as a tile beside liked tracks and your uploads: the newest covers, the newest names. */
export function EveryonesPlaylists() {
  const theme = useAppearance();
  const lists = useResource(loadNewest);
  const preview = everyonesPreview(lists.data?.data ?? []);
  const summary = lists.error || (lists.data && !preview.newest.length) ? 'made by people on plyr.fm'
    : !lists.data ? 'loading…' : `new: ${preview.newest.join(', ')}`;
  return <View style={[styles.tile, theme.large && styles.stackedTile, { backgroundColor: theme.surface, borderColor: theme.line }]}>
    <Link href="/playlists" asChild>
      <Pressable accessibilityRole="link" accessibilityLabel="open everyone's playlists" style={StyleSheet.flatten([styles.open, theme.large && [stacked.row, stacked.tall]])}>
        <Mosaic covers={preview.covers} glyph={false} />
        <View style={[styles.text, theme.large && stacked.words]}>
          <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 18 * theme.scale, fontWeight: '700' }}>everyone's playlists</Text>
          <Text numberOfLines={1} style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale }}>{summary}</Text>
        </View>
        <View aria-hidden style={[styles.round, theme.large && { position: 'absolute', top: (TILE - 44) / 2, right: 0 }, { backgroundColor: theme.raised }]}><CaretRight size={20} color={theme.text} /></View>
      </Pressable>
    </Link>
  </View>;
}

const loadNewest = () => api.playlists({ limit: 16 });

function PlaylistCard({ list, width, owners }: { list: ListSummary; width: number; owners: boolean }) {
  const theme = useAppearance();
  const name = list.metadata.name || 'untitled playlist';
  const hidden = spacePlaylists.isOnlyYou(list);
  return <Link href={{ pathname: '/playlist/[id]', params: { id: list.id } }} asChild>
    <Pressable accessibilityRole="link" accessibilityLabel={hidden ? `${name}, only you` : name} style={StyleSheet.flatten([styles.card, { width }])}>
      <Cover uri={collectionArtwork(list)} size={Math.min(width, 220)} radius={10} />
      <View style={styles.named}>
        {hidden ? <Lock size={13} color={theme.faint} /> : null}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 14.5 * theme.scale, fontWeight: '600' }}>{name}</Text>
      </View>
      {owners ? <View style={styles.by}>
        <Cover uri={list.owner.profile?.avatar_url} size={16} round />
        <Text numberOfLines={1} ellipsizeMode="middle" style={{ flexShrink: 1, color: theme.faint, fontFamily: theme.fontFamily, fontSize: 12.5 * theme.scale }}>{ownerName(list)} · {list.metrics.member_count}</Text>
      </View>
        : <Text numberOfLines={1} style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 12.5 * theme.scale }}>{trackCount(list.metrics.member_count)}</Text>}
    </Pressable>
  </Link>;
}

/** Playlists as a cover grid: yours, led by a card that starts a new one, or everyone's, each saying whose it is. */
export function PlaylistGrid({ lists, newHref, owners = false }: { lists: ListSummary[]; newHref?: Href; owners?: boolean }) {
  const theme = useAppearance();
  const { width: window } = useWindowDimensions();
  const room = Math.min(window, 1100) - 40;
  const columns = theme.large ? 1 : Math.max(2, Math.floor((room + 14) / (176 + 14)));
  const width = Math.floor((room - 14 * (columns - 1)) / columns);
  return <View style={styles.grid}>
    {newHref ? <Link href={newHref} asChild><Pressable accessibilityRole="link" accessibilityLabel="new playlist" style={StyleSheet.flatten([styles.card, { width }])}>
      <View style={[styles.plus, { width: Math.min(width, 220), height: Math.min(width, 220), borderColor: theme.line }]}><Plus size={34} color={theme.faint} /></View>
      <Text numberOfLines={1} style={{ marginTop: 6, color: theme.text, fontFamily: theme.fontFamily, fontSize: 14.5 * theme.scale, fontWeight: '600' }}>new playlist</Text>
    </Pressable></Link> : null}
    {lists.map(list => <PlaylistCard key={list.record.uri} list={list} width={width} owners={owners} />)}
  </View>;
}

const styles = StyleSheet.create({
  tile: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14 },
  stackedTile: { flexDirection: 'column', alignItems: 'stretch' },
  /** Beside the cover, centered on it. */
  corner: { position: 'absolute', top: 10 + (TILE - 44) / 2, right: 10 },
  open: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, minWidth: 0 },
  mosaic: { width: TILE, height: TILE, borderRadius: 9, overflow: 'hidden' },
  quad: { flexDirection: 'row', flexWrap: 'wrap', width: TILE },
  center: { alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0, gap: 2 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, rowGap: 18 },
  card: { gap: 2 },
  by: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  named: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6 },
  plus: { borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
