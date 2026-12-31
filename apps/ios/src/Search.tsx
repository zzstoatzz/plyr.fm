import { sayFailure } from '@plyr/next-core/plain-error';
import { Link, useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { MagnifyingGlass as SearchIcon, X, CaretRight as ChevronRight } from './icons';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import { LoadMore } from './LoadMore';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { api } from './api-client';
import { playState, pressDoes, showsPause, tracksContext } from '@plyr/next-core/play-context';
import { PlayingWave } from './PlayingWave';
import { AddGlyph } from './jam/AddGlyph';
import { type SearchHit } from '@plyr/next-core/api';
import { Cover, Heading, ListRows, Status, useResource, type Play } from './CatalogPieces';
import { RECENT_SEARCHES_KEY, chartArtists, matchingTags, readRecentSearches, rememberSearch } from '@plyr/next-core/search/explore';
import { tagColors } from '@plyr/next-core/tag-colors';
import { Clock } from './icons';
import { readLocal, writeLocal } from './storage';
import { Text } from './Text';
import { stacked } from './stacked';
import { useAppearance } from './appearance';
import { useTrackPlaybackState } from './playback-context';
import { HomeTrackRow } from './HomeTrackRow';
import { WaveLoading } from './WaveLoading';
import { onSearchAgain } from './search-again';
import { useSearch } from './use-search';
import { Action, Copy, inputFontSize, usePageScroll } from './controls';
import { PlayGlyph } from './PlayerGlyph';
import { glassSurface } from './materials';

const filters = [['all', 'all'], ['track', 'tracks'], ['artist', 'artists'], ['album', 'albums'], ['playlist', 'playlists']] as const;
const loadChart = () => api.chart('month', 14).then(page => page.data.map(entry => entry.track));
const loadLists = () => api.playlists({ limit: 8 }).then(page => page.data);
const loadTags = () => api.tags(100).then(page => page.data);

function destination(hit: SearchHit): Href {
  if (hit.type === 'artist') return { pathname: '/u/[handle]', params: { handle: hit.owner.handle || hit.owner.did } };
  if (hit.type === 'track') return { pathname: '/track/[id]', params: { id: hit.id } };
  if (hit.type === 'album') return { pathname: '/album/[id]', params: { id: hit.id } };
  return { pathname: '/playlist/[id]', params: { id: hit.id } };
}

export function Search({ onPlay }: { onPlay: Play }) {
  const theme = useAppearance();
  const player = useTrackPlaybackState();
  const { q, focus } = useLocalSearchParams<{ q?: string | string[]; focus?: string }>();
  const routeQuery = typeof q === 'string' ? Array.from(q).slice(0, 100).join('') : '';
  const [query, setQuery] = useState(routeQuery);
  const [filter, setFilter] = useState<typeof filters[number][0]>('all');
  const [expanded, setExpanded] = useState<string>();
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState<string>();
  const [loadingTrack, setLoadingTrack] = useState<string>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const request = useRef(0);
  const term = query.trim();
  const key = JSON.stringify([term, filter]);
  const limit = expanded === key ? 50 : 20;
  const results = useSearch(term, filter === 'all' ? undefined : filter, limit);
  const [recent, setRecent] = useState(() => readRecentSearches(readLocal(RECENT_SEARCHES_KEY)));
  const saveRecent = (entries: string[]) => { setRecent(entries); writeLocal(RECENT_SEARCHES_KEY, JSON.stringify(entries)); };
  // return can land before the last keystroke's state update, so submit passes the field's own text
  const remember = (text = term) => saveRecent(rememberSearch(recent, text.trim()));
  const tags = useResource(loadTags);
  const tagHits = matchingTags(tags.data ?? [], term);
  useEffect(() => { request.current++; setQuery(routeQuery); setLoadingTrack(undefined); setFailure(undefined); }, [routeQuery]);
  const page = usePageScroll();
  // Focusing a field that's scrolled away makes iOS scroll only until the text shows, which stops short of the field's outline.
  const type = useCallback(() => {
    page?.scrollRef.current?.scrollTo({ y: 0, animated: false });
    input.current?.focus();
  }, [page]);
  // Opening the tab leaves the page free to browse; tapping the tab again is what brings the keyboard up.
  useFocusEffect(useCallback(() => {
    if (focus) type();
    const forget = onSearchAgain(type);
    // Leaving with the field focused would have the stack refocus it, keyboard and all, on the way back.
    return () => { forget(); request.current++; setLoadingTrack(undefined); input.current?.blur(); };
  }, [focus, type]));
  function change(value: string) {
    request.current++; setLoadingTrack(undefined); setFailure(undefined); setExpanded(undefined); setQuery(Array.from(value).slice(0, 100).join(''));
  }
  async function play(hit: SearchHit) {
    const attempt = ++request.current;
    setFailure(undefined);
    const state = playState(tracksContext([hit]), player);
    remember();
    if (state !== 'idle') {
      setLoadingTrack(undefined);
      player.setPlaying(!showsPause(state));
      return;
    }
    setLoadingTrack(hit.id);
    try { const track = await api.track(hit.id); if (attempt === request.current) onPlay(track); }
    catch (error) { if (attempt === request.current) setFailure({ id: hit.id, message: sayFailure(error, 'couldn’t play this. try again.') }); }
    finally { if (attempt === request.current) setLoadingTrack(undefined); }
  }
  return <>
    <View style={[glassSurface(theme), styles.field, { borderColor: focused ? theme.accent : theme.line }]}>
      <SearchIcon size={theme.grow(19)} color={theme.muted} />
      <TextInput ref={input} accessibilityLabel="Search tracks, artists, albums and playlists" placeholder={theme.large ? 'search' : 'tracks, artists, albums, playlists'} placeholderTextColor={theme.muted}
        value={query} onChangeText={change} onSubmitEditing={event => remember(event.nativeEvent.text)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} autoCapitalize="none" autoCorrect={false} returnKeyType="search"
        style={{ flex: 1, minWidth: 0, alignSelf: 'stretch', marginVertical: -OUTLINE, paddingVertical: 12 + OUTLINE, color: theme.text, fontFamily: theme.fontFamily, fontSize: inputFontSize(theme.scale), outlineWidth: 0 }} />
      {query.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" style={styles.clear} onPress={() => { change(''); type(); }}><X size={18} color={theme.muted} /></Pressable>}
    </View>
    {Array.from(term).length < 2 ? <Suggestions onPlay={onPlay} recent={recent} pick={value => { change(value); type(); }} clear={() => saveRecent([])} /> : <>
      <ScrollView horizontal accessibilityLabel="Result types" showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 4 }}>
        {filters.map(([value, label]) => <Pressable key={value} accessibilityRole="button" accessibilityLabel={label} aria-pressed={filter === value} accessibilityState={{ selected: filter === value }} onPress={() => { request.current++; setLoadingTrack(undefined); setFailure(undefined); setExpanded(undefined); setFilter(value); }}
          style={({ pressed }) => ({ minWidth: 44, minHeight: 44, paddingHorizontal: 12, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: filter === value || pressed ? theme.surface : 'transparent' })}><Text style={{ color: filter === value ? theme.text : theme.muted, fontSize: 13 * theme.scale, fontWeight: filter === value ? '700' : '400' }}>{label}</Text></Pressable>)}
      </ScrollView>
      {tagHits.length > 0 && <View testID="search-tags" accessibilityLabel="Matching tags" style={styles.tags}>
        {tagHits.map(tag => {
          const palette = tagColors(tag.name, theme.background, false);
          return <Link key={tag.name} href={{ pathname: '/', params: { tag: tag.name } }} asChild><Pressable accessibilityRole="link" accessibilityLabel={`Tracks tagged ${tag.name}`} onPressIn={() => remember()} style={styles.tagTarget}>
            <View style={[styles.tag, theme.large && { maxWidth: '100%', borderRadius: 22 }, { borderColor: palette.borderColor }]}><Text numberOfLines={1} style={{ color: palette.color, fontSize: 13 * theme.scale }}>{tag.name} <Text style={{ color: theme.muted, fontSize: 12 * theme.scale }}>{tag.track_count}</Text></Text></View>
          </Pressable></Link>;
        })}
      </View>}
      {results.loading && !results.data && <WaveLoading label="searching…" />}
      <Status error={results.error} retry={results.retry} empty={results.data?.length === 0 ? `no results for “${term}”` : undefined} />
      <View testID="search-results">
        {results.data?.map(hit => {
          const state = hit.type === 'track' ? playState(tracksContext([hit]), player) : 'idle';
          const current = state !== 'idle';
          const playing = showsPause(state);
          const does = hit.type === 'track' ? pressDoes(tracksContext([hit]), player) : undefined;
          const content = <>
            <Cover uri={hit.image_url} size={theme.grow(48)} round={hit.type === 'artist'} />
            <View style={[{ flex: 1, minWidth: 0, gap: 4 }, theme.large && stacked.words]}>
              <Text numberOfLines={1} style={{ color: current ? theme.accent : theme.text, fontSize: 15 * theme.scale, fontWeight: '600' }}>{hit.title}</Text>
              <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 13 * theme.scale }}>{`${hit.type} · ${hit.type === 'artist' ? hit.owner.handle : hit.owner.display_name || hit.owner.handle}`}</Text>
            </View>
            {loadingTrack === hit.id ? <Text accessibilityLiveRegion="polite" style={{ color: theme.muted, fontSize: 12 * theme.scale }}>loading…</Text> :
              <View pointerEvents="none" style={{ ...(theme.large ? stacked.corner : {}), width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: hit.type === 'track' ? theme.surface : 'transparent' }}>
                {playing ? <PlayingWave color={theme.accent} /> : does === 'add' || does === 'added' ? <AddGlyph added={does === 'added'} /> : hit.type === 'track' ? <PlayGlyph size={20} color={theme.text} /> : <ChevronRight size={20} color={theme.muted} />}
              </View>}
          </>;
          const control = <Pressable testID={hit.type === 'track' ? 'track-play-control' : undefined} accessibilityRole={hit.type === 'track' ? 'button' : 'link'} accessibilityLabel={`${hit.type}: ${hit.title}, ${hit.owner.display_name || hit.owner.handle}`}
            accessibilityHint={does && { play: 'Play this track', pause: 'Pause this track', add: 'Add this track to the jam', added: 'Already up next in the jam' }[does]}
            disabled={loadingTrack === hit.id} accessibilityState={{ disabled: loadingTrack === hit.id, busy: loadingTrack === hit.id, selected: current }} onPress={hit.type === 'track' ? () => void play(hit) : undefined} onPressIn={() => setPressed(hit.id)} onPressOut={() => setPressed(undefined)}
            style={{ ...styles.result, ...(theme.large ? stacked.row : {}), backgroundColor: pressed === hit.id ? theme.hover : current ? theme.surface : 'transparent' }}>{content}</Pressable>;
          return <View key={`${hit.type}:${hit.id}`}>{hit.type === 'track' ? control : <Link href={destination(hit)} asChild>{control}</Link>}
            {failure?.id === hit.id && <View style={{ paddingVertical: 8, gap: 8 }}><Copy>{failure.message}</Copy><Action label="retry playback" onPress={() => void play(hit)} /></View>}
          </View>;
        })}
      </View>
      {results.loading && results.data && <WaveLoading label="loading more…" />}
      <LoadMore more={results.data?.length === 20 && limit === 20} loading={results.loading} error={results.error} load={() => setExpanded(key)} />
      {!results.loading && results.data?.length === 50 && <Copy>showing the first 50 results. try a more specific search.</Copy>}
    </>}
  </>;
}

/** Before you type, as on the web: your recent searches, the month's top tracks, artists to explore and playlists. */
function Suggestions({ onPlay, recent, pick, clear }: { onPlay: Play; recent: string[]; pick: (query: string) => void; clear: () => void }) {
  const theme = useAppearance();
  const chart = useResource(loadChart);
  const lists = useResource(loadLists);
  const top = chart.data?.slice(0, 8);
  const artists = chartArtists(chart.data ?? []);
  return <View style={{ gap: 16 }}>
    {recent.length > 0 && <View testID="recent-searches" style={{ gap: 4 }}>
      <View style={styles.sectionHead}><Heading>recent searches</Heading><Action label="clear" onPress={clear} /></View>
      {recent.map(value => <Pressable key={value} accessibilityRole="button" accessibilityLabel={`Search for ${value}`} onPress={() => pick(value)}
        style={({ pressed }) => [styles.recent, { backgroundColor: pressed ? theme.hover : 'transparent' }]}>
        <Clock size={16} color={theme.muted} /><Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: 15 * theme.scale }}>{value}</Text>
      </Pressable>)}
    </View>}
    <View style={styles.sectionHead}><Heading>top tracks</Heading><Copy>past month</Copy></View>
    <View>{top?.map(track => <HomeTrackRow key={track.id} track={track} tracks={top} label="top tracks" onPlay={onPlay} returnTo="/search" />)}</View>
    <Status loading={!chart.data && !chart.error} error={chart.error} retry={chart.retry} empty={chart.data?.length === 0 ? 'nothing liked this month yet' : undefined} />
    {artists.length > 0 && <View testID="search-artists" style={{ gap: 8 }}>
      <Heading>artists to explore</Heading>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 14 }}>
        {artists.map(({ artist }) => <Link key={artist.did} href={{ pathname: '/u/[handle]', params: { handle: artist.profile.handle || artist.did } }} asChild>
          <Pressable accessibilityRole="link" accessibilityLabel={artist.profile.display_name || artist.profile.handle} style={StyleSheet.flatten([styles.artist, theme.large && { width: 180 }])}>
            <Cover uri={artist.profile.avatar_url} size={theme.grow(72)} round />
            <Text numberOfLines={1} style={{ color: theme.text, fontSize: 13 * theme.scale, fontWeight: '600', textAlign: 'center' }}>{artist.profile.display_name || artist.profile.handle}</Text>
          </Pressable>
        </Link>)}
      </ScrollView>
    </View>}
    {!!lists.data?.length && <View testID="search-playlists" style={{ gap: 8 }}><Heading>playlists</Heading><ListRows lists={lists.data} /></View>}
  </View>;
}

// the input reaches over the outline, so when iOS scrolls to a field you tap, the outline comes with it
const OUTLINE = 2;
const styles = StyleSheet.create({
  field: { minHeight: 48, borderRadius: 24, borderWidth: OUTLINE, paddingLeft: 14, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 8 },
  clear: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sectionHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
  recent: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 6, borderRadius: 8 },
  artist: { width: 84, alignItems: 'center', gap: 6 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tagTarget: { minHeight: 44, justifyContent: 'center' },
  tag: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, maxWidth: 220 },
  result: { minHeight: 76, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10, borderRadius: 10 }
});
