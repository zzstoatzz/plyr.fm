import { trace } from '../tap-trace';
import { Link, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { Keyboard, Pressable, StyleSheet, TextInput, View, type ViewInstance } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { api } from '../api-client';
import { useAppearance } from '../appearance';
import { Heading, Status, useResource } from '../CatalogPieces';
import { Action, Copy, inputFontSize, usePageScroll } from '../controls';
import { ArrowsClockwise, CaretRight, Graph, MagnifyingGlass, X } from '../icons';
import { Text } from '../Text';
import { WaveLoading } from '../WaveLoading';
import { PickRow } from './PickRow';
import { playlistPicks } from './playlist-making';

const headings = { you: 'start with one of these', name: 'goes with that name', tracks: 'goes with these' };

/** Tracks to put in a playlist, on its own page: ones that go with it, one you look for, or the atlas. */
export function PlaylistAdd({ did, tracks, name, onlyYou, id = 'new', add }: {
  did: string;
  /** everything in the playlist, oldest first */
  tracks: readonly Track[];
  name: string; onlyYou: boolean; id?: string;
  add: (track: Track) => void;
}) {
  const theme = useAppearance();
  const [picks] = useState(() => playlistPicks(did));
  const view = useSyncExternalStore(picks.subscribe, picks.snapshot, picks.snapshot);
  useEffect(() => { picks.update({ tracks, name, onlyYou }); }, [picks, tracks, name, onlyYou]);
  useEffect(() => picks.stop, [picks]);
  const [search, setSearch] = useState('');
  const [focused, setFocused] = useState(false);
  const term = search.trim();
  const looking = Array.from(term).length >= 2;
  const held = useMemo(() => new Set(tracks.map(track => track.record.uri)), [tracks]);
  const heading = headings[view.basis];

  // the list above grows by a row: the page moves with it, so the next tap lands where it was aimed.
  // the first track may move things, since that's the playlist appearing
  const page = usePageScroll();
  const section = useRef<ViewInstance>(null);
  const aimed = useRef<number>(undefined);
  function choose(track: Track) {
    if (tracks.length) section.current?.measureInWindow((_x, y) => { aimed.current = y; });
    add(track);
  }
  useLayoutEffect(() => {
    const before = aimed.current;
    aimed.current = undefined;
    if (before === undefined || !page) return;
    section.current?.measureInWindow((_x, y) => {
      if (y !== before) page.scrollRef.current?.scrollTo({ y: page.scrollMetrics.current.offset + y - before, animated: false });
    });
  }, [tracks, page]);

  // looking for a track puts the field at the top, leaving the space over the keyboard to what it finds
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (!focused || !page) return;
    const shown = Keyboard.addListener('keyboardDidShow', () => {
      const scroll = page.scrollRef.current;
      (scroll?.getNativeScrollRef() as ViewInstance | null)?.measureInWindow((_x, top) => section.current?.measureInWindow((_left, y) => {
        scroll?.scrollTo({ y: page.scrollMetrics.current.offset + y - top - 8, animated: true });
      }));
    });
    return () => shown.remove();
  }, [focused, page]);
  useFocusEffect(useCallback(() => () => { input.current?.blur(); }, []));

  return <View ref={section} collapsable={false} style={[styles.section, focused || looking ? { minHeight: page?.scrollMetrics.current.height } : null]}>
    <View style={[styles.find, { backgroundColor: theme.raised, borderColor: focused ? theme.accent : 'transparent' }]}>
      <MagnifyingGlass size={18} color={theme.faint} />
      <TextInput ref={input} accessibilityLabel="find a track to add" placeholder={tracks.length ? 'add a track' : 'find a track'} placeholderTextColor={theme.muted} value={search} onChangeText={setSearch}
        onFocus={() => { trace('field focus'); setFocused(true); }} onBlur={() => { trace('field blur'); setFocused(false); }} autoCapitalize="none" autoCorrect={false} returnKeyType="search" maxLength={100}
        style={{ flex: 1, minWidth: 0, paddingVertical: 12, color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale) }} />
      {search ? <Pressable accessibilityRole="button" accessibilityLabel="clear" onPress={() => setSearch('')} style={styles.clear}><X size={16} color={theme.muted} /></Pressable> : null}
    </View>
    {looking ? <Found term={term} held={held} add={choose} /> : <>
      <View style={styles.head}>
        <View style={{ flexShrink: 1 }}><Heading>{heading}</Heading></View>
        <Link href={{ pathname: '/atlas', params: { to: id } }} asChild>
          <Pressable accessibilityRole="link" accessibilityLabel="pick from the atlas" style={styles.atlas}>
            <Graph size={16} color={theme.muted} />
            <Text style={{ color: theme.muted, fontSize: 14 * theme.scale, fontWeight: '600' }}>atlas</Text>
            <CaretRight size={13} color={theme.muted} />
          </Pressable>
        </Link>
      </View>
      {view.picks.length ? <>
        <View>{view.picks.map(pick => <PickRow key={pick.track.id} track={pick.track} pick={pick} add={() => choose(pick.track)} />)}</View>
        {view.more ? <Pressable accessibilityRole="button" accessibilityState={{ disabled: view.loading }} disabled={view.loading} onPress={picks.others}
          style={({ pressed }) => [styles.others, { opacity: view.loading || pressed ? 0.5 : 1 }]}>
          <ArrowsClockwise size={16} color={theme.muted} />
          <Text style={{ color: theme.muted, fontSize: 15 * theme.scale, fontWeight: '600' }}>show others</Text>
        </Pressable> : null}
      </> : view.loading ? <WaveLoading label="finding tracks" />
        : view.error ? <><Copy live>{view.error}</Copy><View style={{ flexDirection: 'row' }}><Action label="try again" onPress={picks.retry} /></View></>
          : <Copy>nothing to suggest yet. search, or pick from the atlas.</Copy>}
    </>}
  </View>;
}

function Found({ term, held, add }: { term: string; held: ReadonlySet<string>; add: (track: Track) => void }) {
  const load = useCallback(() => api.findTracks(term, 8), [term]);
  const found = useResource(load, 180);
  if (!found.data) return <Status loading={!found.error} error={found.error} retry={found.retry} />;
  if (!found.data.data.length) return <Copy live>no tracks for “{term}”.</Copy>;
  return <View>{found.data.data.map(track => <PickRow key={track.id} track={track} added={held.has(track.record.uri)} add={() => add(track)} />)}</View>;
}

const styles = StyleSheet.create({
  section: { gap: 6 },
  find: { minHeight: 48, borderRadius: 24, borderWidth: 2, paddingLeft: 14, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 10 },
  clear: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 6 },
  atlas: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  others: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 7, minHeight: 44 },
});
