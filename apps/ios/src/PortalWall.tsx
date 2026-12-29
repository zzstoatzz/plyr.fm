import { memo, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { trackCover } from '@plyr/next-core/artwork';
import { monthHeading, monthLabel, tileHue, wallDay, wallKey, wallMark, wallMonths, wallNote, wallScore, wallTiles, wallTracks, type WallItem } from '@plyr/next-core/catalog/wall';
import { narrowBlock, type WallSpot } from '@plyr/next-core/catalog/wall-shape';
import { useAppearance } from './appearance';
import { Cover } from './CatalogPieces';
import { Books, ImageSquare, type Icon as IconGlyph } from './icons';
import { HEADER_SCALE, Text } from './Text';
import { useWidth } from './use-width';

const GAP = 6;
export type Badge = { icon: IconGlyph; label: string };

/**
 * The you tab's uploads as covers, packed by month with the day in the corner; `months` off (a search, a filter or
 * another sort) is one flat wall of squares with their names. A cover opens its track's page and an album its album's.
 */
export const PortalWall = memo(function PortalWall({ tracks, months, badge, onPick, onAlbum, onMonth }: {
  tracks: Track[]; months: boolean; badge: (track: Track) => Badge | undefined; onPick: (track: Track) => void; onAlbum: (name: string) => void;
  /** where each month's heading sits inside the wall, for the rail */
  onMonth?: (key: string, y: number) => void;
}) {
  const theme = useAppearance();
  const { width, onLayout } = useWidth();
  // days' imports and long months that were unfolded
  const [opened, setOpened] = useState<string[]>([]);
  const blocks = useMemo(() => months ? wallMonths(tracks).map(month => narrowBlock(month, wallTiles(month, opened), wallScore)) : [], [months, tracks, opened]);
  const small = (width - GAP * 2) / 3;
  // a block's six cells, so a tile's place and size follow from the cells it covers
  const cell = (width - GAP * 5) / 6;
  const frame = ({ col, row, wide, tall }: WallSpot) => ({
    left: (col - 1) * (cell + GAP), top: (row - 1) * (small + GAP), width: wide * cell + (wide - 1) * GAP, height: tall * small + (tall - 1) * GAP,
  });
  const press = (item: WallItem) => {
    if (item.kind === 'track') onPick(item.track);
    else if (item.kind === 'album') onAlbum(item.name);
    else setOpened([...opened, wallKey(item)]);
  };
  return <View onLayout={onLayout} style={{ gap: 26 }}>
    {width > 0 && blocks.map(({ month, rows, spots }) => <View key={month.key} accessibilityLabel={month.label} style={{ gap: 9 }}
      onLayout={(event: LayoutChangeEvent) => onMonth?.(month.key, event.nativeEvent.layout.y)}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 22 * theme.scale, fontWeight: '800', letterSpacing: -0.2 }}>{monthHeading(month.key)}</Text>
      <View style={{ height: rows * small + (rows - 1) * GAP }}>
        {spots.map(spot => {
          const place = frame(spot);
          return <View key={wallKey(spot.item)} style={[styles.spot, place]}>
            <WallTile item={spot.item} width={place.width} height={place.height} big={spot.big} badge={badge} onPress={() => press(spot.item)} />
          </View>;
        })}
      </View>
    </View>)}
    {width > 0 && !months && <View accessibilityLabel="your tracks" style={styles.flat}>
      {tracks.map(track => <WallTile key={track.record.uri} item={{ kind: 'track', track }} width={small} height={small} named badge={badge} onPress={() => onPick(track)} />)}
    </View>}
  </View>;
});

/** One cover. In a month it has the day in the corner, and its name when it's big; `named` has its name and plays underneath instead. */
function WallTile({ item, width, height, big = false, named = false, badge, onPress }: {
  item: WallItem; width: number; height: number; big?: boolean; named?: boolean; badge: (track: Track) => Badge | undefined; onPress: () => void;
}) {
  const theme = useAppearance();
  const tracks = wallTracks(item);
  const face = tracks.find(track => trackCover(track)) ?? tracks[0];
  const cover = face && trackCover(face);
  const title = item.kind === 'track' ? item.track.metadata.title : item.kind === 'album' ? item.name : item.kind === 'batch' ? `uploaded ${item.label}` : '';
  const mark = wallMark(item, badge);
  const note = wallNote(item);
  const day = named ? undefined : wallDay(item);
  const label = item.kind === 'more' ? `show ${item.count} more from ${monthLabel(item.month)}`
    : [title, item.kind === 'album' && 'album', mark?.label, note].filter(Boolean).join(', ');
  const hue = tileHue(title);
  const ink = cover ? '#fff' : item.kind === 'more' ? theme.text : `hsl(${hue}, ${theme.dark ? '55%, 80%' : '45%, 26%'})`;
  const words = (size: number, weight: '600' | '700' | '800' = '700') => ({ color: ink, fontFamily: theme.fontFamily, fontSize: size * theme.scale, fontWeight: weight });
  // white on the picture itself, with just enough soft shade behind it to read over a white cover
  const over = cover ? styles.over : undefined;
  const stack = item.kind === 'album' || item.kind === 'batch';
  const side = Math.max(width, height);
  return <Pressable accessibilityRole={item.kind === 'track' || item.kind === 'album' ? 'link' : 'button'} accessibilityLabel={label} onPress={onPress}
    style={({ pressed }) => ({ width, opacity: pressed ? 0.8 : 1 })}>
    <View style={[styles.face, { width, height, backgroundColor: item.kind === 'more' ? theme.surface : cover ? theme.raised : `hsl(${hue}, ${theme.dark ? '26%, 20%' : '42%, 86%'})` }]}>
      {cover && <View style={{ position: 'absolute', left: (width - side) / 2, top: (height - side) / 2 }}><Cover uri={cover} size={side} radius={0} /></View>}
      {cover && !named && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundImage: shade(big, stack) }]} />}
      {item.kind === 'more' && <View style={styles.more}><Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={words(20, '800')}>+{item.count}</Text></View>}
      {!!day && <Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={[words(16), over, styles.day]}>{day}</Text>}
      {stack && <View style={styles.count}><Books size={14} color={ink} /><Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} style={[words(13), over]}>{tracks.length}</Text></View>}
      {(!cover || big) && !named && item.kind !== 'more' && <Text maxFontSizeMultiplier={theme.large ? HEADER_SCALE : undefined} numberOfLines={cover ? 1 : 3} style={[words(big ? 16 : 14), over, styles.title, { right: mark ? 30 : 11 }]}>{title}</Text>}
      {named && !cover && <View style={styles.more}><ImageSquare size={26} color={ink} /></View>}
      {mark && <View style={styles.mark}><mark.icon size={15} color={ink} /></View>}
    </View>
    {named && <>
      <Text numberOfLines={1} style={{ marginTop: 5, color: theme.text, fontFamily: theme.fontFamily, fontSize: 12.5 * theme.scale, fontWeight: '600' }}>{title}</Text>
      <Text numberOfLines={1} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale }}>{note || mark?.label}</Text>
    </>}
  </Pressable>;
}

const shade = (big: boolean, stack: boolean) => [
  'radial-gradient(circle at 0% 0%, rgba(0,0,0,0.55), rgba(0,0,0,0) 42%)',
  stack && 'radial-gradient(circle at 100% 0%, rgba(0,0,0,0.42), rgba(0,0,0,0) 36%)',
  big && 'linear-gradient(to top, rgba(0,0,0,0.48), rgba(0,0,0,0.2) 16%, rgba(0,0,0,0) 34%)',
].filter(Boolean).join(', ');

const styles = StyleSheet.create({
  spot: { position: 'absolute' },
  flat: { flexDirection: 'row', flexWrap: 'wrap', columnGap: GAP, rowGap: 14 },
  face: { borderRadius: 10, overflow: 'hidden' },
  over: { textShadowColor: 'rgba(0,0,0,0.45)', textShadowRadius: 3, textShadowOffset: { width: 0, height: 1 } },
  day: { position: 'absolute', top: 7, left: 10, fontVariant: ['tabular-nums'] },
  count: { position: 'absolute', top: 9, right: 9, flexDirection: 'row', alignItems: 'center', gap: 3 },
  title: { position: 'absolute', left: 11, bottom: 9 },
  mark: { position: 'absolute', right: 9, bottom: 9 },
  more: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
