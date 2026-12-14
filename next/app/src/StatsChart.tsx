import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Polyline } from 'react-native-svg';
import type { StatsPeople } from '@plyr/next-core/api';
import { useAppearance } from './appearance';
import { useAdjustable } from './behaviors/use-adjustable';
import { Cover } from './CatalogPieces';

const HEIGHT = 190;
const COVER = 26;
const ROOM = COVER + 10;

/** "Sun, Nov 22" for a day bar, "week of Dec 7, 2026" for a week; bars are UTC aligned. */
export function barDetail(start: string, hours: number) {
  const date = new Date(start);
  return hours > 24
    ? `week of ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`
    : date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** Busy bars that get their top track's cover perched on them, spaced so covers never touch. */
function perched(series: StatsPeople['series'], people: StatsPeople, width: number) {
  const totals = series.map(bar => bar.likes + bar.adds);
  const floor = Math.max(...totals, 0) * 0.12;
  const gap = Math.ceil((COVER + 4) / Math.max(width / series.length, 1));
  const picked: number[] = [];
  for (const index of totals.map((_, at) => at).sort((a, b) => totals[b] - totals[a])) {
    if (picked.length >= 5 || totals[index] < floor || !totals[index]) break;
    const top = series[index].top;
    if (!top || !people.track_info[top]?.image) continue;
    if (picked.every(other => Math.abs(other - index) >= gap)) picked.push(index);
  }
  return picked;
}

export function StatsChart({ people, plays, selected, onSelect, label }: {
  people: StatsPeople; plays?: number[]; selected?: number; onSelect: (index: number) => void; label: string;
}) {
  const theme = useAppearance();
  const [width, setWidth] = useState(0);
  const series = people.series;
  const count = series.length;
  const most = Math.max(...series.map(bar => bar.likes + bar.adds), 1);
  const scale = (HEIGHT - ROOM) / most;
  // a lone like beside a busy day still shows
  const lift = (entry: StatsPeople['series'][number]) => Math.max(1, 2 / Math.max((entry.likes + entry.adds) * scale, 0.01));
  const slot = count ? width / count : 0;
  const bar = Math.max(slot - (slot > 6 ? 2 : 1), 1);
  const mostPlays = Math.max(...(plays ?? []), 1);
  const line = plays && width ? plays.map((value, at) => `${(at + 0.5) * slot},${HEIGHT - 2 - (value / mostPlays) * (HEIGHT - ROOM)}`).join(' ') : '';
  const current = selected === undefined ? undefined : series[selected];
  const adjustable = useAdjustable({
    label, value: selected ?? count - 1, min: 0, max: Math.max(count - 1, 0), step: 1, onChange: onSelect,
    text: current ? `${barDetail(current.start, people.bucket_hours)}, ${current.likes || current.adds
      ? [current.likes && `${current.likes} ${current.likes === 1 ? 'like' : 'likes'}`, current.adds && `${current.adds} added`].filter(Boolean).join(', ')
      : 'nothing'}` : 'nothing picked',
  });
  return <Pressable
    {...adjustable}
    // without its own activate action, VoiceOver's double tap lands a press on the middle bar
    accessibilityActions={[...adjustable.accessibilityActions, { name: 'activate' }]}
    onPress={event => slot && onSelect(Math.min(Math.max(Math.floor(event.nativeEvent.locationX / slot), 0), count - 1))}
    onLayout={event => setWidth(event.nativeEvent.layout.width)}
    style={{ height: HEIGHT }}>
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {width > 0 && series.map((entry, at) => {
        const dim = selected !== undefined && at !== selected ? 0.45 : 1;
        return <View key={entry.start} style={[styles.bar, { left: at * slot, width: bar, opacity: dim }]}>
          {entry.adds > 0 && <View style={{ height: entry.adds * scale * lift(entry), backgroundColor: theme.added }} />}
          {entry.likes > 0 && <View style={{ height: entry.likes * scale * lift(entry), backgroundColor: theme.accent }} />}
          {!entry.likes && !entry.adds && <View style={{ height: 1, backgroundColor: theme.line }} />}
        </View>;
      })}
      {line ? <Svg style={StyleSheet.absoluteFill} width={width} height={HEIGHT}>
        <Polyline points={line} fill="none" stroke={theme.faint} strokeOpacity={0.5} strokeWidth={1.25} />
      </Svg> : null}
      {width > 0 && perched(series, people, width).map(at => {
        const top = series[at].top!;
        return <View key={top + at} style={[styles.cover, {
          left: Math.min(Math.max((at + 0.5) * slot - COVER / 2, 0), width - COVER),
          bottom: (series[at].likes + series[at].adds) * scale + 3, borderRadius: 6, borderWidth: 2, borderColor: theme.background,
        }]}><Cover uri={people.track_info[top]?.image} size={COVER} radius={4} instant /></View>;
      })}
    </View>
  </Pressable>;
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', bottom: 0, flexDirection: 'column-reverse', borderTopLeftRadius: 1, borderTopRightRadius: 1, overflow: 'hidden' },
  cover: { position: 'absolute' },
});
