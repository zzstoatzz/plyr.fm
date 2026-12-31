import { Link } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { trackArtwork } from '@plyr/next-core/artwork';
import type { PlaylistPick } from '@plyr/next-core/collections/playlist-picks';
import { useAppearance } from '../appearance';
import { artistName, Cover } from '../CatalogPieces';
import { Check, Heart, Plus, Tag, Waveform } from '../icons';
import { PlayGlyph } from '../PlayerGlyph';
import { PlayingArtworkOverlay } from '../PlayingWave';
import { pressLabel } from '@plyr/next-core/play-context';
import { AddCorner } from '../jam/AddGlyph';
import { usePlaybackActions, useTrackPlayback } from '../playback-context';
import { Text } from '../Text';

const marks = { wave: Waveform, heart: Heart, tag: Tag };

/** A track to put in a playlist: hear it from its cover, open it by its name, + adds it. */
export function PickRow({ track, pick, added = false, add }: { track: Track; pick?: PlaylistPick; added?: boolean; add: () => void }) {
  const theme = useAppearance();
  const player = usePlaybackActions();
  const { current, playing, does, toggle } = useTrackPlayback(track);
  const title = track.metadata.title || 'untitled';
  const Mark = pick && typeof pick.mark === 'string' ? marks[pick.mark] : undefined;
  return <View style={styles.row}>
    <Pressable accessibilityRole="button" accessibilityLabel={pressLabel(does, title)} onPress={() => toggle(() => player.play(track))}>
      <Cover uri={trackArtwork(track)} size={52} radius={7} />
      {playing ? <PlayingArtworkOverlay /> : does === 'add' || does === 'added' ? <AddCorner queue added={does === 'added'} /> : <View aria-hidden pointerEvents="none" style={styles.play}><PlayGlyph size={13} color="#fff" /></View>}
    </Pressable>
    <Link href={{ pathname: '/track/[id]', params: { id: track.id } }} asChild>
      <Pressable accessibilityRole="link" accessibilityLabel={`${title} by ${artistName(track)}${pick ? `, ${pick.why}` : ''}`} style={styles.words}>
        <Text numberOfLines={1} style={{ color: current ? theme.accent : theme.text, fontSize: 16 * theme.scale, fontWeight: '600' }}>{title}</Text>
        <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 14 * theme.scale }}>{artistName(track)}</Text>
        {pick ? <View style={styles.why}>
          {typeof pick.mark === 'object' ? <Cover uri={pick.mark.face} size={16} round /> : Mark ? <Mark size={13} color={theme.faint} weight={pick.mark === 'heart' ? 'fill' : 'regular'} /> : null}
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.faint, fontSize: 12.5 * theme.scale }}>{pick.why}</Text>
        </View> : null}
      </Pressable>
    </Link>
    <Pressable accessibilityRole="button" accessibilityLabel={added ? `${title} is in this playlist` : `Add ${title}`} accessibilityState={{ disabled: added }} disabled={added} onPress={add}
      style={({ pressed }) => [styles.add, { borderColor: added ? 'transparent' : pressed ? theme.accent : theme.line }]}>
      {added ? <Check size={18} color={theme.accent} weight="bold" /> : <Plus size={18} color={theme.text} />}
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 74 },
  play: { position: 'absolute', right: 4, bottom: 4, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: '#0009' },
  words: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center', gap: 1 },
  why: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  add: { width: 44, height: 44, borderRadius: 22, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
