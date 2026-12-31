import { trackArtwork } from '@plyr/next-core/artwork';
import { DotsThree as Ellipsis } from './icons';
import { Link } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { useAppearance } from './appearance';
import { artistName, Cover, type Play } from './CatalogPieces';
import { cardSurface } from './materials';
import { Text } from './Text';
import { TrackMenu } from './TrackMenu';
import type { Anchor } from './Sheet';
import { PlayerControl } from './PlayerControl';
import { PlayingArtworkOverlay } from './PlayingWave';
import { useTrackPlayback } from './playback-context';
import { pressLabel } from '@plyr/next-core/play-context';
import { AddGlyph } from './jam/AddGlyph';
import { GestureDetector } from 'react-native-gesture-handler';
import { useTrackPress } from './TrackPress';
import { stacked } from './stacked';
import { TrackStats } from './TrackLikes';
import { ExplicitMark } from './ExplicitMark';
import { isExplicit } from '@plyr/next-core/content-labels';

/** `label` names the list these tracks are, for the queue. */
export function HomeTrackRow({ track, tracks, label, onPlay, returnTo = '/', height }: { height?: number; track: Track; tracks: Track[]; label: string; onPlay: Play; returnTo?: string }) {
  const theme = useAppearance();
  const { playing, does, toggle } = useTrackPlayback(track);
  const { row, hold, menu } = useTrackPress(track, returnTo);
  return <View testID="home-track-row" style={{ height, paddingBottom: 8 }}><GestureDetector gesture={hold}><View ref={row} style={[styles.row, cardSurface(theme), theme.large && [stacked.row, stacked.tall, { paddingRight: 12 }]]}>
    <Pressable testID="track-play-control" accessibilityRole="button" accessibilityLabel={pressLabel(does, track.metadata.title)} onPress={() => toggle(() => onPlay(track, tracks, label))}
      style={({ pressed }) => [StyleSheet.absoluteFill, { borderRadius: 8, backgroundColor: pressed ? theme.hover : 'transparent' }]} />
    <View pointerEvents="none">
      <Cover uri={trackArtwork(track)} size={theme.grow(44)} />
      {playing && <PlayingArtworkOverlay />}
    </View>
    <View pointerEvents="box-none" style={[styles.meta, theme.large && stacked.words]}>
      <Link href={`/track/${track.id}`} asChild><Pressable accessibilityRole="link" accessibilityLabel={`Track details: ${track.metadata.title}`} style={styles.titleLink}><Text numberOfLines={1} style={{ flexShrink: 1, color: theme.text, fontSize: 15 * theme.scale, fontWeight: '600' }}>{track.metadata.title}</Text>{isExplicit(track) && <ExplicitMark />}</Pressable></Link>
      <Link href={`/u/${encodeURIComponent(track.artist.profile.handle || track.artist.did)}`} asChild><Pressable accessibilityRole="link" style={styles.link}><Text numberOfLines={1} style={{ color: theme.muted, fontSize: 13 * theme.scale }}>{artistName(track)}</Text></Pressable></Link>
      <TrackStats track={track} returnTo={returnTo} />
    </View>
    {(does === 'add' || does === 'added') && <View pointerEvents="none"><AddGlyph added={does === 'added'} /></View>}
    <View pointerEvents="box-none" style={theme.large && stacked.corner}><HomeTrackActions track={track} returnTo={returnTo} /></View>
    {menu}
  </View></GestureDetector></View>;
}

export function HomeTrackActions({ track, returnTo = '/' }: { track: Track; returnTo?: string }) {
  const [menu, setMenu] = useState<Anchor>();
  const button = useRef<ViewInstance>(null);
  const open = () => {
    const fallback = { x: 0, y: 0, width: 0, height: 0 };
    if (!button.current) return setMenu(fallback);
    button.current.measureInWindow((x, y, width, height) => setMenu({ x, y, width, height }));
  };
  return <View ref={button} style={styles.actions}>
    <PlayerControl icon={Ellipsis} label={`More options for ${track.metadata.title}`} onPress={open} />
    {menu && <TrackMenu track={track} returnTo={returnTo} anchor={menu.width ? menu : undefined} close={() => setMenu(undefined)} />}
  </View>;
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingLeft: 12, paddingRight: 4 },
  meta: { flex: 1, minWidth: 0 },
  link: { minHeight: 24, justifyContent: 'center', alignSelf: 'flex-start', maxWidth: '100%' },
  titleLink: { minHeight: 24, justifyContent: 'center', alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6 },
  actions: { flexDirection: 'row', alignItems: 'center' }
});
