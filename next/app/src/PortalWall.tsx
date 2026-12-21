import { useRef, useState } from 'react';
import { PanResponder, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { trackCover } from '@plyr/next-core/artwork';
import { packMonth, tileHue, wallKey, wallMonths, type RailMonth, type WallItem, type WallMonth } from '@plyr/next-core/catalog/wall';
import { useAppearance } from './appearance';
import { Cover } from './CatalogPieces';
import { Plus, type Icon as IconGlyph } from './icons';
import { Text } from './Text';
import { useWidth } from './use-width';
import { useAdjustable } from './behaviors/use-adjustable';

const GAP = 4;
export type Badge = { icon: IconGlyph; label: string };

/** The you tab's uploads as covers by month; `months` off (a search, a filter or another sort) is one flat wall. */
export function PortalWall({ tracks, months, badge, onPick, onMonth }: {
  tracks: Track[]; months: boolean; badge: (track: Track) => Badge | undefined; onPick: (track: Track) => void;
  /** where each month's heading sits inside the wall, for the rail */
  onMonth?: (key: string, y: number) => void;
}) {
  const theme = useAppearance();
  const { width, onLayout } = useWidth();
  const [opened, setOpened] = useState<string>();
  const grouped: WallMonth[] = months ? wallMonths(tracks)
    : [{ key: 'all', label: '', count: tracks.length, items: tracks.map(track => ({ kind: 'track', track, big: false })) }];
  const size = Math.floor((width - GAP * 2) / 3);
  const tile = (item: WallItem, side = size) => {
    const key = wallKey(item);
    return <WallTile key={key} item={item} size={side} open={opened === key} badge={badge}
      onPress={() => { if (item.kind === 'track') onPick(item.track); else setOpened(opened === key ? undefined : key); }} />;
  };
  const albumOpen = (items: WallItem[]) => {
    const album = items.find(item => item.kind === 'album' && wallKey(item) === opened);
    return album?.kind === 'album' && <View style={[styles.album, { borderColor: theme.line, backgroundColor: theme.surface }]}>
      <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '700' }}>{album.name}</Text>
      <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>album · {album.tracks.length} tracks this month</Text>
      {album.tracks.map((track, index) => <Pressable key={track.record.uri} accessibilityRole="button" accessibilityLabel={track.metadata.title} onPress={() => onPick(track)}
        style={({ pressed }) => [styles.albumRow, { borderColor: theme.hairline, opacity: pressed ? 0.6 : 1 }]}>
        <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale }}>{index + 1}. {track.metadata.title}</Text>
      </Pressable>)}
    </View>;
  };
  return <View onLayout={onLayout} style={{ gap: 6 }}>
    {width > 0 && grouped.map(month => <View key={month.key} accessibilityLabel={months ? month.label : 'your tracks'}
      onLayout={months ? (event: LayoutChangeEvent) => onMonth?.(month.key, event.nativeEvent.layout.y) : undefined} style={{ gap: GAP }}>
      {months && <View accessibilityRole="header" style={styles.heading}>
        <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, fontWeight: '700' }}>{month.label}</Text>
        <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13.5 * theme.scale }}>{month.count} {month.count === 1 ? 'upload' : 'uploads'}</Text>
      </View>}
      {packMonth(month.items, 3).map(block => block.kind === 'feature'
        ? <View key={wallKey(block.big)} style={{ gap: GAP }}>
          <View style={{ flexDirection: 'row', gap: GAP }}>
            {tile(block.big, size * 2 + GAP)}
            <View style={{ gap: GAP }}>{block.side.map(item => tile(item))}</View>
          </View>
          {albumOpen(block.side)}
        </View>
        : <View key={wallKey(block.items[0]!)} style={{ gap: GAP }}>
          <View style={{ flexDirection: 'row', gap: GAP }}>{block.items.map(item => tile(item))}</View>
          {albumOpen(block.items)}
        </View>)}
    </View>)}
  </View>;
}

function WallTile({ item, size, open, badge, onPress }: { item: WallItem; size: number; open: boolean; badge: (track: Track) => Badge | undefined; onPress: () => void }) {
  const theme = useAppearance();
  const face = item.kind === 'track' ? item.track : item.tracks.find(track => trackCover(track)) ?? item.tracks[0]!;
  const cover = trackCover(face);
  const title = item.kind === 'track' ? item.track.metadata.title : item.name;
  const mark = item.kind === 'track' ? badge(item.track) : undefined;
  const plays = item.kind === 'track' ? item.track.metrics.play_count : 0;
  const big = item.kind === 'track' && item.big;
  const label = item.kind === 'album' ? `${title}, album, ${item.tracks.length} tracks`
    : [title, mark?.label, plays && `${plays} ${plays === 1 ? 'play' : 'plays'}`].filter(Boolean).join(', ');
  const hue = tileHue(title);
  const small = { fontFamily: theme.fontFamily, fontSize: 12 * theme.scale, fontWeight: '700' } as const;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={item.kind === 'album' ? { expanded: open } : undefined} onPress={onPress}
    style={({ pressed }) => ({ width: size, height: size, opacity: pressed ? 0.8 : 1 })}>
    {item.kind === 'album' && <View style={[StyleSheet.absoluteFill, styles.under, { backgroundColor: theme.line }]} />}
    <View style={[StyleSheet.absoluteFill, styles.face, { backgroundColor: cover ? theme.raised : `hsl(${hue}, ${theme.dark ? '26%, 20%' : '42%, 86%'})` }]}>
      {cover ? <Cover uri={cover} size={size} radius={0} /> : <View style={styles.bare}>
        <Text numberOfLines={4} style={{ color: `hsl(${hue}, ${theme.dark ? '55%, 80%' : '45%, 26%'})`, fontFamily: theme.fontFamily, fontSize: (big ? 22 : 15) * theme.scale, fontWeight: '700' }}>{title}</Text>
        {item.kind === 'track' && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, opacity: 0.8 }}>
          <Plus size={11} color={`hsl(${hue}, ${theme.dark ? '55%, 80%' : '45%, 26%'})`} />
          <Text style={[small, { color: `hsl(${hue}, ${theme.dark ? '55%, 80%' : '45%, 26%'})` }]}>add cover</Text>
        </View>}
      </View>}
      {cover && <View style={styles.caption}>
        <Text numberOfLines={big || item.kind === 'album' ? 2 : 1} style={[small, { color: '#fff' }]}>
          {item.kind === 'album' ? item.name : `${big ? `${title} · ` : ''}${plays} ${plays === 1 ? 'play' : 'plays'}`}
        </Text>
      </View>}
      {item.kind === 'album' && <View style={[styles.count, { backgroundColor: theme.accent }]}><Text style={[small, { color: theme.onAccent }]}>{item.tracks.length}</Text></View>}
      {mark && <View style={styles.badge}><mark.icon size={13} color="#fff" /></View>}
    </View>
  </Pressable>;
}

/** Every month since the first upload down the screen's edge; press or drag to jump. Notch length is how busy the month was. */
export function MonthRail({ rail, current, onJump }: { rail: RailMonth[]; current?: string; onJump: (key: string) => void }) {
  const theme = useAppearance();
  const height = useRef(0);
  const [dragging, setDragging] = useState<string>();
  const latest = useRef({ rail, onJump });
  latest.current = { rail, onJump };
  const at = (y: number) => {
    const { rail: months } = latest.current;
    const index = Math.max(0, Math.min(months.length - 1, Math.floor(y / Math.max(1, height.current) * months.length)));
    // empty months have nothing to show: land on the nearest busy one above
    return months.slice(0, index + 1).reverse().find(month => month.count) ?? months.find(month => month.count);
  };
  const move = (y: number) => {
    const month = at(y);
    if (!month) return;
    setDragging(month.key);
    latest.current.onJump(month.key);
  };
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: event => move(event.nativeEvent.locationY),
    onPanResponderMove: event => move(event.nativeEvent.locationY),
    onPanResponderRelease: () => setDragging(undefined),
    onPanResponderTerminate: () => setDragging(undefined),
  })).current;
  const shown = dragging ?? current;
  const bubble = dragging && rail.find(month => month.key === dragging);
  const busy = rail.filter(month => month.count);
  const place = Math.max(0, busy.findIndex(month => month.key === shown));
  // newest month first on screen; swiping up moves to a newer month
  const adjustable = useAdjustable({ label: 'jump to a month', value: busy.length - 1 - place, min: 0, max: Math.max(0, busy.length - 1), step: 1,
    text: busy[place]?.label ?? '', onChange: value => { const month = busy[busy.length - 1 - value]; if (month) onJump(month.key); } });
  return <View {...adjustable}
    onLayout={event => { height.current = event.nativeEvent.layout.height; }} {...responder.panHandlers} style={styles.rail}>
    {rail.map(month => <View key={month.key} pointerEvents="none" style={styles.notch}>
      <View style={{ height: 4, borderRadius: 2, width: month.count ? 4 + month.weight * 18 : 2, backgroundColor: month.key === shown ? theme.accent : theme.muted, opacity: month.key === shown ? 1 : 0.55 }} />
    </View>)}
    {bubble && <View pointerEvents="none" style={[styles.bubble, { top: `${rail.indexOf(bubble) / rail.length * 100}%`, backgroundColor: theme.accent }]}>
      <Text numberOfLines={1} style={{ color: theme.onAccent, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '800' }}>{bubble.label}</Text>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', paddingTop: 10, paddingBottom: 2 },
  face: { borderRadius: 8, overflow: 'hidden' },
  under: { borderRadius: 8, transform: [{ translateX: 4 }, { translateY: -4 }] },
  bare: { flex: 1, justifyContent: 'space-between', padding: 9 },
  caption: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 7, paddingTop: 14, paddingBottom: 5, backgroundColor: 'rgba(0,0,0,0.45)' },
  count: { position: 'absolute', top: 6, left: 6, paddingHorizontal: 8, paddingVertical: 1, borderRadius: 999 },
  badge: { position: 'absolute', right: 5, bottom: 5, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.62)' },
  album: { gap: 4, padding: 12, borderWidth: 1, borderRadius: 12, marginVertical: 2 },
  albumRow: { minHeight: 44, justifyContent: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  rail: { position: 'absolute', right: 2, top: 150, bottom: 140, width: 34, justifyContent: 'space-between' },
  notch: { flex: 1, alignItems: 'flex-end', justifyContent: 'center', paddingRight: 6 },
  bubble: { position: 'absolute', right: 40, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12 },
});
