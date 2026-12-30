import { router } from 'expo-router';
import { useCallback } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { AtlasPoint } from '@plyr/next-core/atlas/types';
import { pressLabel, tracksContext } from '@plyr/next-core/play-context';
import { api } from '../api-client';
import { useAppearance } from '../appearance';
import { Cover, useResource } from '../CatalogPieces';
import { Round } from '../HeroPieces';
import { Check, ListPlus, Plus, X } from '../icons';
import type { PlaylistMaker } from '@plyr/next-core/collections/playlist-maker';
import { usePlaylistMaker } from '../collections/playlist-making';
import { glassSurface } from '../materials';
import { PauseGlyph, PlayGlyph } from '../PlayerGlyph';
import { usePlayContext, usePlaybackActions } from '../playback-context';
import { Text } from '../Text';

/** The track a tap picked on the map: play it from here, or open its page. */
export function AtlasSelection({ point, maker, onClose }: { point: AtlasPoint; /** the playlist the map is picking for */ maker?: PlaylistMaker; onClose: () => void }) {
  const theme = useAppearance();
  const player = usePlaybackActions();
  const load = useCallback(() => api.track(String(point.id)), [point.id]);
  const track = useResource(load);
  const { does, press } = usePlayContext(tracksContext(track.data ? [track.data] : []));
  const uri = track.data?.record.uri;
  const inside = !!usePlaylistMaker(maker)?.tracks.some(item => item.record.uri === uri);
  // beside a playlist's own +, the jam's is the queue
  const Glyph = { play: PlayGlyph, pause: PauseGlyph, add: maker ? ListPlus : Plus, added: Check }[does];
  const detail = track.error ? 'couldn’t find this track on plyr.fm.' : maker ? point.artist : `${point.artist} · ${point.plays.toLocaleString()} ${point.plays === 1 ? 'play' : 'plays'}`;
  return <View style={[styles.card, glassSurface(theme)]}>
    <Pressable accessibilityRole="link" accessibilityLabel={`Open ${point.title}`} disabled={!track.data} style={styles.open}
      onPress={() => track.data && router.push({ pathname: '/track/[id]', params: { id: track.data.id } })}>
      <Cover uri={point.thumb} size={44} />
      <View style={styles.words}>
        <Text numberOfLines={maker ? 2 : 1} style={{ color: theme.text, fontSize: 15 * theme.scale, fontWeight: '700' }}>{point.title}</Text>
        <Text numberOfLines={1} style={{ color: track.error ? theme.danger : theme.muted, fontSize: 13 * theme.scale }}>{detail}</Text>
      </View>
    </Pressable>
    {!track.error && <Round label={pressLabel(does, point.title)}
      onPress={() => track.data && press(() => player.play(track.data!))}>
      <Glyph size={22} color={track.data ? theme.text : theme.faint} />
    </Round>}
    {maker && !track.error ? <Pressable accessibilityRole="button" accessibilityLabel={inside ? `${point.title} is in this playlist` : `Add ${point.title}`} disabled={!track.data || inside}
      onPress={() => track.data && maker.add(track.data)} style={({ pressed }) => [styles.add, { backgroundColor: theme.accent, opacity: !track.data || inside || pressed ? 0.7 : 1 }]}>
      {inside ? <Check size={20} color={theme.onAccent} flat weight="bold" /> : <Plus size={20} color={theme.onAccent} flat weight="bold" />}
    </Pressable> : <Pressable accessibilityRole="button" accessibilityLabel="Close track" onPress={onClose} style={styles.close}>
      <X size={18} color={theme.muted} />
    </Pressable>}
  </View>;
}

const styles = StyleSheet.create({
  card: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 18, padding: 6 },
  open: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  words: { flex: 1, minWidth: 0, gap: 1 },
  add: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  close: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }
});
