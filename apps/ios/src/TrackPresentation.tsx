import { trackArtwork } from '@plyr/next-core/artwork';
import { Prose, Text } from './Text';
import { Link, useRouter } from 'expo-router';
import { Tags } from './NowPlayingDetails';
import { type ReactNode, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { useAppearance } from './appearance';
import { Cover, artistName } from './CatalogPieces';
import { useAlbumId } from './use-album-id';
import { ExplicitMark } from './ExplicitMark';
import { isExplicit } from '@plyr/next-core/content-labels';

export function TrackPresentation({ track, controls, stats, utilities, access, comments, byline, notes, related }: {
  track: Track; controls: ReactNode; stats: ReactNode; utilities: ReactNode; access?: ReactNode; comments?: ReactNode;
  /** the description with its tracklist; the plain description when left out */ notes?: ReactNode;
  /** more from the artist and similar tracks, after comments */ related?: ReactNode;
  /** a few words after the artist's name, like who can listen when it isn't everyone */ byline?: string;
}) {
  const theme = useAppearance();
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const [available, setAvailable] = useState(width);
  const compact = width < 600;
  const artwork = Math.min(available, Math.max(112, Math.min(compact ? width * 0.54 : 300, height * 0.32)));
  return <View style={styles.page} onLayout={event => { if (event.nativeEvent.layout.width > 0) setAvailable(event.nativeEvent.layout.width); }}>
    <Cover uri={trackArtwork(track)} size={artwork} radius={12} />
    <View style={styles.identity}>
      <Text accessibilityRole="header" aria-level={1} style={{ color: theme.text, fontFamily: theme.fontFamily,
        textAlign: 'center', fontWeight: '800', fontSize: (compact ? 28 : 32) * theme.scale,
        lineHeight: (compact ? 34 : 39) * theme.scale, letterSpacing: -0.5 }}>{track.metadata.title}</Text>
      <View style={styles.byline}>
        {isExplicit(track) && <ExplicitMark size={16} />}
        <Link href={{ pathname: '/u/[handle]', params: { handle: track.artist.profile.handle || track.artist.did } }}
          style={{ minHeight: 44, maxWidth: '100%', textAlign: 'center', paddingVertical: 11, color: theme.muted, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale }}>
          {artistName(track)}
        </Link>
        {!!track.metadata.features?.length && <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, lineHeight: 22 * theme.scale }}>feat.</Text>}
        {track.metadata.features?.map((guest, index, all) => <Link key={guest.did} href={{ pathname: '/u/[handle]', params: { handle: guest.handle || guest.did } }}
          style={{ minHeight: 44, paddingVertical: 11, color: theme.muted, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale }}>
          {(guest.display_name || guest.handle) + (index < all.length - 1 ? ',' : '')}
        </Link>)}
        {byline && <Text style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, lineHeight: 22 * theme.scale, textAlign: 'center' }}>· {byline}</Text>}
      </View>
      {track.metadata.album && <TrackAlbumLine track={track} />}
    </View>
    <View style={[styles.controls, theme.large && { flexWrap: 'wrap', rowGap: 12 }]}>{controls}</View>
    <View style={[styles.tags, theme.large && { marginVertical: 0 }]}><Tags track={track} navigate={target => router.navigate(target)} centered testID="track-tags" /></View>
    {access}
    <View style={styles.stats}>{stats}</View>
    <View style={styles.utilities}>{utilities}</View>
    {notes ?? (track.metadata.description && <View style={styles.description}><Prose links>{track.metadata.description}</Prose></View>)}
    {comments}
    {related}
  </View>;
}

/** The album under the byline; a link once the artist's album by that name is found. */
function TrackAlbumLine({ track }: { track: Track }) {
  const theme = useAppearance();
  const id = useAlbumId(track);
  const style = { color: theme.muted, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, lineHeight: 22 * theme.scale, textAlign: 'center' } as const;
  if (!id) return <Text style={style}>{track.metadata.album}</Text>;
  return <Link testID="track-album" href={{ pathname: '/album/[id]', params: { id } }} accessibilityLabel={`Album: ${track.metadata.album}`} style={style}>{track.metadata.album}</Link>;
}

const styles = StyleSheet.create({
  page: { width: '100%', maxWidth: 640, alignSelf: 'center', alignItems: 'center', paddingTop: 16, paddingBottom: 20, gap: 18 },
  identity: { width: '100%', alignItems: 'center', gap: 4 },
  byline: { maxWidth: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', columnGap: 6 },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', width: '100%', maxWidth: 380 },
  tags: { alignSelf: 'stretch', marginVertical: -6 },
  stats: { minHeight: 22, alignItems: 'center', marginTop: -8 },
  utilities: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', columnGap: 28, rowGap: 12 },
  description: { alignSelf: 'stretch', marginTop: 8 }
});
