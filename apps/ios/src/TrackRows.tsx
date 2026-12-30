import { Link } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import type { Track } from '@plyr/next-core/api';
import { trackArtwork } from '@plyr/next-core/artwork';
import { useAppearance } from './appearance';
import { artistName, Row, type Play } from './CatalogPieces';
import { formatDuration } from './home-state';
import { PlayGlyph as PlayIcon } from './PlayerGlyph';
import { PlayingWave } from './PlayingWave';
import { AddGlyph } from './jam/AddGlyph';
import { useTrackPlayback } from './playback-context';
import { Text } from './Text';
import { useTrackPress } from './TrackPress';
import { TrackStats } from './TrackLikes';
import { useGatedWarm } from './gated-warm';
import { useAuth } from './auth';
import { useBlocked } from './moderation/blocking';
import { ExplicitMark } from './ExplicitMark';
import { pressLabel } from '@plyr/next-core/play-context';
import { isExplicit } from '@plyr/next-core/content-labels';

export function TrackRows({ tracks: all, onPlay }: { tracks: Track[]; onPlay: Play }) {
  // a block made on this screen hides rows already loaded; later loads leave them out at the source
  const blocked = useBlocked();
  const tracks = blocked.size ? all.filter(track => !blocked.has(track.artist.did)) : all;
  return <View style={styles.rows}>{tracks.map((track, index) => <TrackRow key={`${track.id}:${index}`} track={track} onPlay={() => onPlay(track, tracks)} />)}</View>;
}

function TrackRow({ track, onPlay }: { track: Track; onPlay: () => void }) {
  const { row, hold, menu } = useTrackPress(track);
  // a gated row on screen is resolved ahead, so pressing it only fetches audio
  useGatedWarm(track, !!useAuth().agent);
  return <>
    <GestureDetector gesture={hold}><View collapsable={false}><Row rowRef={row}
      href={{ pathname: '/track/[id]', params: { id: track.id } }}
      title={track.metadata.title}
      explicit={isExplicit(track)}
      subtitle={artistName(track)}
      meta={<TrackStats track={track} />}
      image={trackArtwork(track)}
      action={<RowPlay track={track} onPress={onPlay} />}
    /></View></GestureDetector>
    {menu}
  </>;
}

/** An album's tracks share its cover, so rows lead with the track number instead. */
export function AlbumRows({ tracks, onPlay }: { tracks: Track[]; onPlay: Play }) {
  return <View>{tracks.map((track, index) => <AlbumRow key={`${track.id}:${index}`} track={track} number={index + 1}
    onPlay={() => onPlay(track, tracks)} last={index === tracks.length - 1} />)}</View>;
}

function AlbumRow({ track, number, onPlay, last }: { track: Track; number: number; onPlay: () => void; last: boolean }) {
  const colors = useAppearance();
  const { current } = useTrackPlayback(track);
  const { row, hold, menu } = useTrackPress(track);
  const length = <Text style={{ color: colors.faint, fontFamily: colors.fontFamily, fontSize: 14 * colors.scale, fontVariant: ['tabular-nums'] }}>{formatDuration(track.metadata.duration_seconds)}</Text>;
  return <>
    <GestureDetector gesture={hold}><View ref={row} collapsable={false}
      style={[styles.albumRow, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline }]}>
      <Link href={{ pathname: '/track/[id]', params: { id: track.id } }} asChild>
        <Pressable accessibilityRole="link" style={styles.rowLink}>
          <Text style={[styles.number, colors.large && { width: undefined, minWidth: 24 }, { color: current ? colors.accent : colors.faint, fontFamily: colors.fontFamily, fontSize: 15 * colors.scale }]}>{number}</Text>
          <View style={styles.albumText}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text numberOfLines={2} style={[styles.rowTitle, { flexShrink: 1, color: current ? colors.accent : colors.text, fontFamily: colors.fontFamily, fontSize: 16 * colors.scale }]}>{track.metadata.title}</Text>
              {isExplicit(track) && <ExplicitMark />}
            </View>
            {colors.large && length}
          </View>
          {!colors.large && length}
        </Pressable>
      </Link>
      <RowPlay track={track} onPress={onPlay} />
    </View></GestureDetector>
    {menu}
  </>;
}

function RowPlay({ track, onPress }: { track: Track; onPress: () => void }) {
  const colors = useAppearance();
  const { playing, does, toggle } = useTrackPlayback(track);
  return <Pressable accessibilityRole="button" accessibilityLabel={pressLabel(does, track.metadata.title)} onPress={() => toggle(onPress)}
    style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
    {playing ? <PlayingWave color={colors.accent} /> : does === 'add' || does === 'added' ? <AddGlyph added={does === 'added'} /> : <PlayIcon size={colors.grow(20)} color={colors.text} fill={colors.text} />}
  </Pressable>;
}

const styles = StyleSheet.create({
  rows: { gap: 8 },
  albumRow: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 56, paddingLeft: 2 },
  rowLink: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  rowTitle: { fontWeight: '600' },
  albumText: { flex: 1, minWidth: 0 },
  number: { width: 24, textAlign: 'right', fontVariant: ['tabular-nums'] },
});
