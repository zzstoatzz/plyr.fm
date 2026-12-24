import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Play, PencilSimple, Remove, type Icon } from '../icons';
import { Pressable, TextInput, View, type ScrollViewInstance } from 'react-native';
import { api } from '../api-client';
import { type Track } from '@plyr/next-core/api';
import { facets, filterTracks, loadAll } from '@plyr/next-core/catalog/owned';
import { Action, Copy, inputFontSize, usePageScroll } from '../controls';
import { Heading, Status } from '../CatalogPieces';
import { useAppearance } from '../appearance';
import { Text } from '../Text';
import { QueueReorder } from '../QueueReorder';
import { formatDuration } from '../home-state';
import { ExplicitMark } from '../ExplicitMark';
import { PlayingWave } from '../PlayingWave';
import { PlayerControl } from '../PlayerControl';
import { previewBars, useTrackPreview } from '../publishing/use-track-preview';

export interface AlbumRow {
  key: string; title: string;
  /** a second line, such as the length */
  detail?: string;
  /** a file on this device: the row plays it before upload */
  uri?: string;
  explicit?: boolean; sexual?: boolean;
}

/**
 * An album's tracks in order: rows move by their grip and swipe away like the queue's. Rows with a file play it on
 * tap, drawing its waveform as it plays; the playing row also holds its labels and rename.
 */
export function AlbumTracks({ entries, disabled, move, remove, rename, toggleExplicit, toggleSexual }: {
  entries: AlbumRow[];
  disabled: boolean;
  /** moves the row at `from` so it sits at `to` */
  move: (from: number, to: number) => void;
  remove: (index: number) => void;
  rename?: (index: number, title: string) => void;
  toggleExplicit?: (index: number) => void;
  toggleSexual?: (index: number) => void;
}) {
  const page = usePageScroll();
  const fallbackRef = useRef<ScrollViewInstance | null>(null);
  const fallbackMetrics = useRef({ offset: 0, height: 0, contentHeight: 0 });
  const preview = useTrackPreview();
  const [renaming, setRenaming] = useState<string>();
  const { stop } = preview;
  // a row taken out (or the whole list gone, once the upload starts) stops its sound
  useEffect(() => { if (preview.current && !entries.some(entry => entry.key === preview.current)) stop(); }, [entries, preview.current, stop]);
  useEffect(() => { if (disabled) stop(); }, [disabled, stop]);
  // leaving the screen (another tab, the album page) ends the preview
  useFocusEffect(useCallback(() => stop, [stop]));
  return <QueueReorder queue={entries} start={0} keyOf={entry => entry.key} labelOf={entry => entry.title || 'untitled track'} still={entry => entry.key === renaming}
    move={(from, to) => { if (!disabled) move(from, to); }}
    remove={disabled ? undefined : index => remove(index)}
    scrollRef={page?.scrollRef ?? fallbackRef} scrollMetrics={page?.scrollMetrics ?? fallbackMetrics} onDragging={value => page?.onDragging(value)}
    renderTrack={(entry, index, dismiss) => <AlbumTrackRow entry={entry} index={index} disabled={disabled}
      open={preview.current === entry.key} playing={preview.current === entry.key && preview.playing}
      time={preview.time} duration={preview.duration} wave={preview.wave(entry.key)}
      onPlay={() => preview.toggle(entry.key, entry.uri)} dismiss={dismiss}
      renaming={renaming === entry.key} setRenaming={value => setRenaming(value ? entry.key : undefined)}
      rename={rename && (title => rename(index, title))}
      toggleExplicit={toggleExplicit && (() => toggleExplicit(index))} toggleSexual={toggleSexual && (() => toggleSexual(index))} />} />;
}

function AlbumTrackRow({ entry, index, disabled, open, playing, time, duration, wave, onPlay, dismiss, renaming, setRenaming, rename, toggleExplicit, toggleSexual }: {
  entry: AlbumRow; index: number; disabled: boolean; open: boolean; playing: boolean; time: number; duration: number; wave?: number[];
  onPlay: () => void; dismiss: () => void; renaming: boolean; setRenaming: (value: boolean) => void;
  rename?: (title: string) => void; toggleExplicit?: () => void; toggleSexual?: () => void;
}) {
  const theme = useAppearance();
  const playable = !!entry.uri;
  const name = entry.title.trim() || `track ${index + 1}`;
  const title = <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
    {renaming && rename ? <TextInput value={entry.title} onChangeText={rename} maxLength={256} autoFocus editable={!disabled} returnKeyType="done"
      onBlur={() => setRenaming(false)} onSubmitEditing={() => setRenaming(false)} accessibilityLabel={`Title for track ${index + 1}`}
      style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale), fontWeight: '600', paddingVertical: 2, borderBottomWidth: 1, borderColor: theme.accent }} />
      : <Text numberOfLines={1} style={{ color: entry.title.trim() ? theme.text : theme.faint, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, fontWeight: '600' }}>{entry.title.trim() || 'needs a title'}</Text>}
    {!!entry.detail && <Text numberOfLines={1} style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{entry.detail}</Text>}
  </View>;
  return <View testID={`album-entry-${index}`} style={{ paddingLeft: 8, paddingVertical: 6, borderRadius: 10, backgroundColor: open ? theme.surface : 'transparent' }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
      {playable && <Pressable accessibilityRole="button" accessibilityLabel={`${playing ? 'Pause' : 'Play'} ${name}${entry.detail ? `, ${entry.detail}` : ''}`} onPress={onPlay} hitSlop={4}
        accessibilityActions={disabled ? undefined : [{ name: 'delete', label: 'Remove' }]} onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'delete') dismiss(); }}
        style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: playing ? theme.accent : theme.raised, opacity: pressed ? 0.8 : 1 })}>
        {playing ? <PlayingWave color={theme.onAccent} live={false} /> : <Play size={16} color={theme.text} fill={theme.text} />}
      </Pressable>}
      {playable && !renaming ? <Pressable accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden onPress={onPlay} style={{ flex: 1, minWidth: 0 }}>{title}</Pressable> : title}
      {!!entry.explicit && <ExplicitMark />}
      {!playable && <PlayerControl icon={Remove} label={`Remove ${name}`} disabled={disabled} onPress={dismiss} />}
    </View>
    {open && <View style={{ gap: 10, paddingLeft: 56, paddingRight: 4, paddingTop: 6, paddingBottom: 6 }}>
      <Wave bars={wave} progress={duration ? time / duration : 0} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: -4 }}>
        <Text style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale, fontVariant: ['tabular-nums'] }}>{formatDuration(time) || '0:00'}</Text>
        <Text style={{ color: theme.faint, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale, fontVariant: ['tabular-nums'] }}>{formatDuration(duration)}</Text>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {toggleExplicit && <LabelChip label="explicit" a11y={`Explicit, ${name}`} on={!!entry.explicit} disabled={disabled} onPress={toggleExplicit} />}
        {toggleSexual && <LabelChip label="sexual content" a11y={`Sexual content, ${name}`} on={!!entry.sexual} disabled={disabled} onPress={toggleSexual} />}
        {rename && <LabelChip label="rename" icon={PencilSimple} a11y={`Rename ${name}`} on={renaming} disabled={disabled} onPress={() => setRenaming(!renaming)} />}
        <LabelChip label="remove" icon={Remove} a11y={`Remove ${name}`} on={false} disabled={disabled} onPress={dismiss} />
      </View>
    </View>}
  </View>;
}

/** Bars heard so far stand at their loudness; the rest of the file is a flat line until it plays. */
function Wave({ bars, progress }: { bars?: number[]; progress: number }) {
  const theme = useAppearance();
  const head = Math.floor(progress * previewBars);
  // scaled to the file's loudest bar so a quiet recording still shows its shape
  const loudest = Math.max(0.12, ...(bars ?? []));
  return <View aria-hidden style={{ flexDirection: 'row', alignItems: 'center', gap: 2, height: 40 }}>
    {Array.from({ length: previewBars }, (_, bar) => {
      const level = bars?.[bar] ?? 0;
      return <View key={bar} style={{ flex: 1, height: level ? Math.max(4, Math.round(level / loudest * 40)) : 3, borderRadius: 1,
        backgroundColor: !level ? theme.line : bar <= head ? theme.accent : theme.muted }} />;
    })}
  </View>;
}

function LabelChip({ label, a11y, on, disabled, onPress, icon: Mark }: { label: string; a11y: string; on: boolean; disabled?: boolean; onPress: () => void; icon?: Icon }) {
  const theme = useAppearance();
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: on, disabled }} accessibilityLabel={a11y} disabled={disabled} onPress={onPress} hitSlop={6}
    style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1,
      borderColor: on ? theme.text : theme.line, backgroundColor: on ? theme.text : pressed ? theme.hover : 'transparent', opacity: disabled ? 0.5 : 1 })}>
    {Mark && <Mark size={13} color={on ? theme.background : theme.muted} />}
    <Text style={{ color: on ? theme.background : theme.muted, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{label}</Text>
  </Pressable>;
}

const noLabel = () => '';

/** Your posted tracks by search or tag, never as one long list to scroll. */
export function OwnTrackSearch({ did, selected, disabled, add }: { did: string; selected: string[]; disabled: boolean; add: (track: Track) => void }) {
  const theme = useAppearance();
  const [all, setAll] = useState<Track[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string>();
  useEffect(() => {
    let live = true;
    loadAll(cursor => api.tracks({ artist_did: did, limit: 100, cursor }))
      .then(tracks => { if (live) setAll(tracks.filter(track => track.artist.did === did)); }, () => { if (live) setError('could not load your tracks.'); });
    return () => { live = false; };
  }, [did]);
  const tags = all ? facets(all, noLabel).tags.slice(0, 8) : [];
  const searching = !!query.trim() || !!tag;
  const found = all && searching ? filterTracks(all, { query, sort: 'recent', tag }, noLabel).slice(0, 30) : [];
  return <View style={{ gap: 10 }}>
    <Heading>add tracks you've posted</Heading>
    <TextInput value={query} onChangeText={setQuery} placeholder="find your tracks" placeholderTextColor={theme.faint} accessibilityLabel="Find your tracks"
      autoCorrect={false} autoCapitalize="none" returnKeyType="search" editable={!disabled}
      style={{ minHeight: 44, paddingHorizontal: 14, borderRadius: 12, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale) }} />
    {!!tags.length && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{tags.map(item => <Pressable key={item.name} accessibilityRole="button"
      accessibilityState={{ selected: tag === item.name }} onPress={() => setTag(tag === item.name ? undefined : item.name)}
      style={{ minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, borderColor: tag === item.name ? theme.text : theme.line, backgroundColor: tag === item.name ? theme.text : 'transparent' }}>
      <Text style={{ color: tag === item.name ? theme.background : theme.text, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{item.name} · {item.count}</Text>
    </Pressable>)}</View>}
    <Status loading={!all && !error} error={error} />
    {found.map(track => <Action key={track.record.uri}
      label={`${selected.includes(track.record.uri) ? 'Added' : 'Add'} ${track.metadata.title}`}
      disabled={disabled || !track.record.cid || selected.includes(track.record.uri)} onPress={() => add(track)} />)}
    {all && searching && !found.length && <Copy>nothing matches.</Copy>}
  </View>;
}
