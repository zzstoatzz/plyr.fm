import { memo, useState } from 'react';
import { Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { trackCover } from '@plyr/next-core/artwork';
import { monthLabel, packMonth, tileHue, wallKey, wallMark, wallMonths, wallTiles, wallTracks, type WallItem, type WallMonth } from '@plyr/next-core/catalog/wall';
import { useAppearance } from './appearance';
import { Cover } from './CatalogPieces';
import { Plus, type Icon as IconGlyph } from './icons';
import { Text } from './Text';
import { useWidth } from './use-width';

const GAP = 6;
const ROW = 12;
export type Badge = { icon: IconGlyph; label: string };

/** The you tab's uploads as covers by month; `months` off (a search, a filter or another sort) is one flat wall. */
export const PortalWall = memo(function PortalWall({ tracks, months, badge, onPick, onMonth }: {
  tracks: Track[]; months: boolean; badge: (track: Track) => Badge | undefined; onPick: (track: Track) => void;
  /** where each month's heading sits inside the wall, for the rail */
  onMonth?: (key: string, y: number) => void;
}) {
  const theme = useAppearance();
  const { width, onLayout } = useWidth();
  const [opened, setOpened] = useState<string>();
  // months opened past their first three rows
  const [full, setFull] = useState<string[]>([]);
  const grouped: WallMonth[] = months ? wallMonths(tracks)
    : [{ key: 'all', label: '', count: tracks.length, items: tracks.map(track => ({ kind: 'track', track, big: false })) }];
  const size = Math.floor((width - GAP * 2) / 3);
  const tile = (item: WallItem, side = size) => {
    const key = wallKey(item);
    return <WallTile key={key} item={item} size={side} open={opened === key} badge={badge} onPress={() => {
      if (item.kind === 'track') onPick(item.track);
      else if (item.kind === 'more') setFull([...full, item.month]);
      else setOpened(opened === key ? undefined : key);
    }} />;
  };
  const stackOpen = (items: WallItem[]) => {
    const stack = items.find(item => (item.kind === 'album' || item.kind === 'batch') && wallKey(item) === opened);
    if (stack?.kind !== 'album' && stack?.kind !== 'batch') return null;
    return <View style={[styles.album, { borderColor: theme.line, backgroundColor: theme.surface }]}>
      <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '700' }}>{stack.kind === 'album' ? stack.name : `uploaded ${stack.label}`}</Text>
      <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{stack.kind === 'album' ? `album · ${stack.tracks.length} ${stack.tracks.length === 1 ? 'track' : 'tracks'} this month` : `${stack.tracks.length} ${stack.tracks.length === 1 ? 'track' : 'tracks'} at once`}</Text>
      {stack.tracks.map((track, index) => {
        const mark = badge(track);
        return <Pressable key={track.record.uri} accessibilityRole="link" accessibilityLabel={[track.metadata.title, mark?.label].filter(Boolean).join(', ')} onPress={() => onPick(track)}
        style={({ pressed }) => [styles.albumRow, { borderColor: theme.hairline, opacity: pressed ? 0.6 : 1 }]}>
        <Text style={{ width: 28, color: theme.muted, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontVariant: ['tabular-nums'] }}>{index + 1}</Text>
        <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale }}>{track.metadata.title}</Text>
        {mark && <mark.icon size={14} color={theme.muted} />}
      </Pressable>;
      })}
    </View>;
  };
  return <View onLayout={onLayout} style={{ gap: 8 }}>
    {width > 0 && grouped.map(month => <View key={month.key} accessibilityLabel={months ? month.label : 'your tracks'}
      onLayout={months ? (event: LayoutChangeEvent) => onMonth?.(month.key, event.nativeEvent.layout.y) : undefined} style={{ gap: ROW }}>
      {months && <View accessibilityRole="header" style={styles.heading}>
        <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, fontWeight: '700' }}>{month.label}</Text>
        <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13.5 * theme.scale }}>{month.count} {month.count === 1 ? 'upload' : 'uploads'}</Text>
      </View>}
      {packMonth(months ? wallTiles(month, full.includes(month.key)) : month.items, 3).map(block => block.kind === 'feature'
        ? <View key={wallKey(block.big)} style={{ gap: ROW }}>
          <View style={{ flexDirection: 'row', gap: GAP }}>
            {tile(block.big, size * 2 + GAP)}
            <View style={{ gap: ROW }}>{block.side.map(item => tile(item))}</View>
          </View>
          {stackOpen(block.side)}
        </View>
        : <View key={wallKey(block.items[0]!)} style={{ gap: ROW }}>
          <View style={{ flexDirection: 'row', gap: GAP }}>{block.items.map(item => tile(item))}</View>
          {stackOpen(block.items)}
        </View>)}
    </View>)}
  </View>;
});

/** One cover with its name under it; nothing sits on the picture but small marks. */
function WallTile({ item, size, open, badge, onPress }: { item: WallItem; size: number; open: boolean; badge: (track: Track) => Badge | undefined; onPress: () => void }) {
  const theme = useAppearance();
  const tracks = wallTracks(item);
  const stack = item.kind === 'album' || item.kind === 'batch';
  const face = tracks.find(track => trackCover(track)) ?? tracks[0];
  const cover = face && trackCover(face);
  const title = item.kind === 'track' ? item.track.metadata.title : item.kind === 'album' ? item.name : item.kind === 'batch' ? item.label : 'show all';
  const mark = wallMark(item, badge);
  const plays = item.kind === 'track' ? item.track.metrics.play_count : 0;
  const big = item.kind === 'track' && item.big;
  const label = item.kind === 'album' ? [item.name, 'album', `${item.tracks.length} ${item.tracks.length === 1 ? 'track' : 'tracks'}`, mark?.label].filter(Boolean).join(', ')
    : item.kind === 'batch' ? [`${item.tracks.length} uploads on ${item.label}`, mark?.label].filter(Boolean).join(', ')
      : item.kind === 'more' ? `show ${item.count} more from ${monthLabel(item.month)}`
        : [title, mark?.label, plays && `${plays} ${plays === 1 ? 'play' : 'plays'}`].filter(Boolean).join(', ');
  const hue = tileHue(title);
  const ink = `hsl(${hue}, ${theme.dark ? '55%, 80%' : '45%, 26%'})`;
  const small = { fontFamily: theme.fontFamily, fontSize: 12 * theme.scale, fontWeight: '700' } as const;
  return <Pressable accessibilityRole={item.kind === 'track' ? 'link' : 'button'} accessibilityLabel={label} accessibilityState={stack || item.kind === 'more' ? { expanded: open } : undefined} onPress={onPress}
    style={({ pressed }) => ({ width: size, gap: 5, opacity: pressed ? 0.8 : 1 })}>
    <View style={{ width: size, height: size }}>
      {stack && <View style={[StyleSheet.absoluteFill, styles.under, { backgroundColor: theme.line }]} />}
      {item.kind === 'more'
        ? <View style={[StyleSheet.absoluteFill, styles.face, styles.more, { borderColor: theme.line }]}>
          <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 20 * theme.scale, fontWeight: '800' }}>+{item.count}</Text>
        </View>
        : <View style={[StyleSheet.absoluteFill, styles.face, { backgroundColor: cover ? theme.raised : `hsl(${hue}, ${theme.dark ? '26%, 20%' : '42%, 86%'})` }]}>
          {cover ? <Cover uri={cover} size={size} radius={0} /> : stack ? <View style={styles.bare}>
            <View>
              <Text style={{ color: ink, fontFamily: theme.fontFamily, fontSize: 30 * theme.scale, lineHeight: 32 * theme.scale, fontWeight: '800' }}>{tracks.length}</Text>
              <Text style={[small, { color: ink }]}>tracks</Text>
            </View>
            <Text style={[small, { color: ink, opacity: 0.8 }]}>{item.kind === 'album' ? 'album' : 'uploaded together'}</Text>
          </View> : <View style={styles.bare}>
            <Text numberOfLines={4} style={{ color: ink, fontFamily: theme.fontFamily, fontSize: (big ? 22 : 15) * theme.scale, fontWeight: '700' }}>
              {title}
            </Text>
            {item.kind === 'track' && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, opacity: 0.8 }}>
              <Plus size={11} color={ink} />
              <Text style={[small, { color: ink }]}>add cover</Text>
            </View>}
          </View>}
          {stack && cover && <View style={[styles.count, { backgroundColor: theme.accent }]}><Text style={[small, { color: theme.onAccent }]}>{tracks.length}</Text></View>}
          {mark && <View style={[styles.badge, { backgroundColor: theme.background }]}><mark.icon size={13} color={theme.text} /></View>}
        </View>}
    </View>
    <Text numberOfLines={1} style={{ color: item.kind === 'more' ? theme.muted : theme.text, fontFamily: theme.fontFamily, fontSize: (big ? 14 : 12.5) * theme.scale, fontWeight: '600' }}>{title}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingTop: 10, paddingBottom: 2 },
  face: { borderRadius: 8, overflow: 'hidden' },
  under: { borderRadius: 8, transform: [{ translateX: 4 }, { translateY: -4 }] },
  bare: { flex: 1, justifyContent: 'space-between', padding: 9 },
  more: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderStyle: 'dashed', backgroundColor: 'transparent' },
  count: { position: 'absolute', top: 6, left: 6, paddingHorizontal: 8, paddingVertical: 1, borderRadius: 999 },
  badge: { position: 'absolute', right: 5, bottom: 5, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  album: { gap: 4, padding: 12, borderWidth: 1, borderRadius: 12, marginVertical: 2 },
  albumRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
});
