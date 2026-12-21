import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import type { ListSummary } from '@plyr/next-core/api';
import { findPlaylists, withTracks } from '@plyr/next-core/collections/everyones-playlists';
import { api } from './api-client';
import { useAppearance } from './appearance';
import { Heading, Status, usePages } from './CatalogPieces';
import { Copy, inputFontSize } from './controls';
import { MagnifyingGlass, X } from './icons';
import { PlaylistGrid } from './LibraryPieces';
import { LoadMore } from './LoadMore';

const loadPlaylists = (cursor?: string) => api.playlists({ limit: 30, cursor });

/** Everyone's playlists: a cover grid saying whose each one is, and a field that finds one by name. */
export function PlaylistsBrowse() {
  const theme = useAppearance();
  const lists = usePages(loadPlaylists);
  const [query, setQuery] = useState('');
  const term = query.trim();
  const found = useFound(term);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const shown = withTracks(lists.data);
  return <>
    <Heading main>playlists</Heading>
    <Copy>made by people on plyr.fm, newest first</Copy>
    <View style={[styles.field, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      <MagnifyingGlass size={18} color={theme.muted} />
      <TextInput ref={input} accessibilityLabel="find a playlist" placeholder="find a playlist" placeholderTextColor={theme.muted}
        value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} returnKeyType="search"
        style={{ flex: 1, minWidth: 0, paddingVertical: 12, color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale), outlineWidth: 0 }} />
      {query ? <Pressable accessibilityRole="button" accessibilityLabel="clear search" style={styles.clear} onPress={() => { setQuery(''); input.current?.focus(); }}><X size={18} color={theme.muted} /></Pressable> : null}
    </View>
    {term ? <>
      {found && found.term === term && !found.lists.length ? <Copy>no playlists match “{term}”.</Copy> : null}
      {found ? <PlaylistGrid lists={found.lists} owners /> : null}
    </> : <>
      <PlaylistGrid lists={shown} owners />
      <Status loading={lists.loading} error={lists.error} retry={lists.more} empty={!lists.loading && !lists.error && !shown.length ? 'no playlists yet.' : undefined} />
      <LoadMore more={lists.cursor} loading={lists.loading} error={lists.error} load={lists.more} />
    </>}
  </>;
}

function useFound(term: string) {
  const [found, setFound] = useState<{ term: string; lists: ListSummary[] }>();
  useEffect(() => {
    if (!term) { setFound(undefined); return; }
    const request = new AbortController();
    const wait = setTimeout(() => {
      void findPlaylists(api, term, request.signal).then(lists => { if (!request.signal.aborted) setFound({ term, lists }); }, () => undefined);
    }, 200);
    return () => { clearTimeout(wait); request.abort(); };
  }, [term]);
  return found;
}

const styles = StyleSheet.create({
  field: { minHeight: 48, borderRadius: 12, borderWidth: 1, paddingLeft: 14, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  clear: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
