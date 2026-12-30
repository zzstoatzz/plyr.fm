import { Link, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { playlistIdFromUri, type StatsPeople, type StatsRange } from '@plyr/next-core/api';
import { trackIdFromUri } from '@plyr/next-core/record-ids';
import { busiestBar, didWhat, foldPlays, leftOut, personName } from '@plyr/next-core/stats-people';
import { api } from './api-client';
import { useAppearance } from './appearance';
import { useTabs } from './behaviors/use-tabs';
import { Cover, Heading, Status, sayUnlessOffline, useResource } from './CatalogPieces';
import { Action, Copy, Field, Page, row } from './controls';
import { compactCount } from './home-state';
import { StatsChart, barDetail } from './StatsChart';
import { Text } from './Text';
import { stacked } from './stacked';

const ranges: { value: StatsRange; label: string; phrase: string }[] = [
  { value: 'week', label: '7 days', phrase: 'in the last 7 days' },
  { value: 'month', label: '30 days', phrase: 'in the last 30 days' },
  { value: 'year', label: 'year', phrase: 'in the last year' },
  { value: 'all', label: 'all time', phrase: 'all time' },
];
type Artist = { did: string; name: string };

const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

export default function Stats() {
  const theme = useAppearance();
  const [range, setRange] = useState<StatsRange>('month');
  const [artist, setArtist] = useState<Artist>();
  const [query, setQuery] = useState('');
  const term = query.trim().replace(/^@/, '');
  const loadPeople = useCallback(() => api.statsPeople(range, artist?.did), [range, artist?.did]);
  const result = useResource(loadPeople, 0, true);
  // the last answer for the same scope stays up, dimmed, while the next range loads
  const [shown, setShown] = useState<{ did?: string; data: StatsPeople }>();
  useEffect(() => { if (result.data) setShown({ did: artist?.did, data: result.data }); }, [result.data, artist?.did]);
  const people = result.data ?? (shown && shown.did === artist?.did ? shown.data : undefined);
  const loadOverview = useCallback(() => artist ? Promise.resolve(undefined) : api.statsOverview(range), [range, artist]);
  const overview = useResource(loadOverview, 0, true).data;
  const tabs = useTabs({ label: 'time range', value: range, onChange: setRange });
  const span = ranges.find(entry => entry.value === range)!;
  return <Page title="stats">
    <View style={styles.section}>
      {artist ? <View style={row}>
        <Text style={{ flex: 1, color: theme.text, fontSize: 17 * theme.scale, fontWeight: '700' }}>stats for {artist.name}</Text>
        <Action label="back to everyone" onPress={() => setArtist(undefined)} />
      </View> : <>
        <Field label="find an artist" placeholder="artist name or @handle" value={query} onChangeText={setQuery}
          autoCapitalize="none" autoCorrect={false} returnKeyType="search" maxLength={100} />
        {[...term].length >= 2 && <ArtistMatches key={term} term={term} pick={picked => { setArtist(picked); setQuery(''); }} />}
      </>}
      <View {...tabs.list} style={styles.ranges}>{ranges.map(entry => {
        const { role, selected, onPress, nativeID } = tabs.tab(entry.value);
        return <Pressable key={entry.value} nativeID={nativeID} role={role} accessibilityState={{ selected }} accessibilityLabel={`show ${entry.label}`}
          onPress={onPress} style={styles.rangeTab}>
          <Text style={{ color: selected ? theme.text : theme.muted, fontWeight: selected ? '700' : '400', fontSize: 15 * theme.scale,
            borderBottomWidth: 2, borderColor: selected ? theme.text : 'transparent', paddingBottom: 2 }}>{entry.label}</Text>
        </Pressable>;
      })}</View>
    </View>
    {people && !result.data && result.error && <Status error={sayUnlessOffline(result.error, `couldn’t load ${artist ? `stats for ${artist.name}` : span.label}.`)} retry={result.retry} />}
    {people ? <View style={{ gap: 28, opacity: result.data ? 1 : 0.55 }}>
      <PeopleView key={`${people.range}${artist?.did ?? ''}`} people={people} artist={artist}
        plays={overview?.range === people.range ? foldPlays(overview, people) : undefined} phrase={span.phrase} />
      {!artist && overview && overview.range === people.range && <Text style={{ color: theme.muted, fontSize: 14 * theme.scale }}>
        {plural(overview.plays, 'play')}{range === 'all' ? '' : ` ${span.phrase}`} · {plural(overview.uploads, 'new track')}
      </Text>}
    </View> : <Status loading={!result.error} error={sayUnlessOffline(result.error, `couldn’t load ${artist ? `stats for ${artist.name}` : 'stats'}.`)} retry={result.retry} />}
  </Page>;
}

function ArtistMatches({ term, pick }: { term: string; pick: (artist: Artist) => void }) {
  const theme = useAppearance();
  const load = useCallback(() => api.search(term, { types: 'artist', limit: 6 }), [term]);
  const matches = useResource(load, 180);
  if (!matches.data) return <Status loading={!matches.error} error={sayUnlessOffline(matches.error, 'couldn’t find artists.')} retry={matches.retry} />;
  if (!matches.data.data.length) return <Copy live>no artists found for “{term}”.</Copy>;
  return <View>{matches.data.data.map(hit => <Pressable key={hit.id} accessibilityRole="button"
    accessibilityLabel={`show stats for ${hit.title}, @${hit.owner.handle}`}
    onPress={() => pick({ did: hit.owner.did, name: hit.title })} style={[styles.line, { borderColor: theme.hairline }]}>
    <Cover uri={hit.image_url} size={38} round />
    <View style={styles.name}>
      <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15 * theme.scale }}>{hit.title}</Text>
      <Text style={{ color: theme.muted, fontSize: 13 * theme.scale }}>@{hit.owner.handle}</Text>
    </View>
  </Pressable>)}</View>;
}

function PeopleView({ people, artist, plays, phrase }: { people: StatsPeople; artist?: Artist; plays?: number[]; phrase: string }) {
  const theme = useAppearance();
  const [picked, setPicked] = useState<number>();
  const selected = picked ?? busiestBar(people.series);
  const bar = selected === undefined ? undefined : people.series[selected];
  const listName = (uri: string) => people.list_names[uri] || 'untitled playlist';
  const big = { color: theme.text, fontSize: 40 * theme.scale, fontWeight: '800', fontVariant: ['tabular-nums'] } as const;
  const fit = { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.5 } as const;
  const addedBy = new Map(people.added_tracks.map(entry => [entry.uri, entry]));
  const inLists = (uris: string[], count: number) => `in ${uris.slice(0, 2).map(listName).join(', ')}${count > 2 ? ` and ${count - 2} more` : ''}`;
  // an artist's tracks: liked first, then ones only added to playlists
  const artistTracks = [
    ...people.tracks.map(entry => ({ ...entry, added: addedBy.get(entry.uri) })),
    ...people.added_tracks.filter(entry => !people.tracks.some(liked => liked.uri === entry.uri)).map(entry => ({ uri: entry.uri, likes: 0, likers: [], added: entry })),
  ];
  const small = { color: theme.muted, fontSize: 14 * theme.scale };
  const empty = !people.likes && !people.added;
  const over = leftOut(people);
  return <View style={{ gap: 28 }}>
    <View accessibilityLabel="likes and playlist adds" style={styles.hero}>
      <View style={[styles.figure, theme.large && stacked.line]}>
        <Text {...fit} style={[big, { color: theme.accent }]}>{people.likes.toLocaleString()}</Text>
        <Text style={small}>{people.likes === 1 ? 'like' : 'likes'} {people.likers ? `from ${plural(people.likers, 'person', 'people')}` : phrase}</Text>
      </View>
      <View style={[styles.figure, theme.large && stacked.line]}>
        <Text {...fit} style={[big, { color: theme.added }]}>{people.added.toLocaleString()}</Text>
        <Text style={small}>added to playlists · {artist
          ? `${plural(people.lists, 'playlist')} by ${plural(people.adders, 'person', 'people')}`
          : plural(people.new_playlists, 'new playlist')}</Text>
      </View>
    </View>
    {over && <Text style={small}>{over}</Text>}
    {empty ? <Copy>no likes or playlist adds {phrase}.</Copy> : <>
      <View style={{ gap: 6 }}>
        <StatsChart people={people} plays={plays} selected={selected} onSelect={setPicked}
          label={`likes and playlist adds ${phrase}${artist ? ` for ${artist.name}` : ''}`} />
        <View style={row}>
          <Key color={theme.accent} label="likes" />
          <Key color={theme.added} label="added to playlists" />
          {plays && <Key color={theme.faint} label="plays" line />}
        </View>
      </View>
      {bar && <View style={styles.section}>
        <Heading>{barDetail(bar.start, people.bucket_hours).toLowerCase()}</Heading>
        <Text style={small}>{bar.likes || bar.adds ? `${plural(bar.likes, 'like')} · ${bar.adds.toLocaleString()} added` : 'nothing'}</Text>
        {!bar.people.length && <Copy>no likes or playlist adds here.</Copy>}
        {bar.people.map(entry => <Person key={entry.did} people={people} did={entry.did} detail={didWhat(entry, listName)}
          covers={[...new Set([...entry.liked, ...entry.added])]} />)}
      </View>}
      {artist ? <Ranked title="tracks" rows={artistTracks.slice(0, 8).map(entry => ({
        uri: entry.uri, faces: entry.likers, detail: entry.added && inLists(entry.added.list_uris, entry.added.lists),
        ...(entry.likes ? { count: entry.likes, spoken: plural(entry.likes, 'like'), color: theme.accent }
          : { count: entry.added?.lists ?? 0, spoken: `in ${plural(entry.added?.lists ?? 0, 'playlist')}`, color: theme.added }),
      }))} people={people} /> : <Ranked title="most liked" rows={people.tracks.slice(0, 5).map(entry => ({
        uri: entry.uri, count: entry.likes, spoken: plural(entry.likes, 'like'), color: theme.accent, faces: entry.likers,
        detail: people.track_info[entry.uri]?.artist ?? undefined,
      }))} people={people} />}
      {!artist && <Ranked title="in playlists" rows={people.added_tracks.slice(0, 5).map(entry => ({
        uri: entry.uri, count: entry.lists, spoken: `in ${plural(entry.lists, 'playlist')}`, color: theme.added,
        detail: inLists(entry.list_uris, entry.lists),
      }))} people={people} />}
      <View style={styles.section}>
        <Heading>{artist ? `who liked or added ${artist.name}` : 'people'}</Heading>
        {people.people.slice(0, 6).map(entry => <Person key={entry.did} people={people} did={entry.did}
          detail={[entry.likes && plural(entry.likes, 'like'), entry.adds && `${entry.adds.toLocaleString()} added`,
            entry.made.length && `made ${entry.made.slice(0, 2).map(listName).join(', ')}`].filter(Boolean).join(' · ')}
          covers={entry.liked} />)}
      </View>
    </>}
    {people.playlists.length > 0 && <View style={styles.section}>
      <Heading>{artist ? `new playlists with ${artist.name}` : 'new playlists'}</Heading>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
        {people.playlists.map(list => <Link key={list.uri} href={{ pathname: '/playlist/[id]', params: { id: playlistIdFromUri(list.uri) } }} asChild>
          <Pressable accessibilityRole="link" accessibilityLabel={`${list.name || 'untitled playlist'} by ${personName(people, list.did).name}, ${plural(list.tracks, 'track')}`}
            style={{ width: 112, gap: 4 }}>
            <Cover uri={people.track_info[list.cover]?.image} size={112} radius={6} />
            <Text numberOfLines={2} style={{ color: theme.text, fontWeight: '700', fontSize: 14 * theme.scale }}>{list.name || 'untitled playlist'}</Text>
            <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 12.5 * theme.scale }}>{personName(people, list.did).name}</Text>
            <Text numberOfLines={1} style={{ color: theme.faint, fontSize: 12 * theme.scale }}>{plural(list.tracks, 'track')}</Text>
          </Pressable>
        </Link>)}
      </ScrollView>
    </View>}
  </View>;
}

function Key({ color, label, line = false }: { color: string; label: string; line?: boolean }) {
  const theme = useAppearance();
  return <View style={[row, { gap: 5 }]}>
    <View style={line ? { width: 12, height: 1.5, backgroundColor: color } : { width: 9, height: 9, borderRadius: 2, backgroundColor: color }} />
    <Text style={{ color: theme.muted, fontSize: 13 * theme.scale }}>{label}</Text>
  </View>;
}

function profileHref(people: StatsPeople, did: string): Href | undefined {
  const { handle } = personName(people, did);
  return handle ? { pathname: '/u/[handle]', params: { handle } } : undefined;
}

function Person({ people, did, detail, covers = [] }: { people: StatsPeople; did: string; detail: string; covers?: string[] }) {
  const theme = useAppearance();
  const { name } = personName(people, did);
  const href = profileHref(people, did);
  const body = <View style={[styles.line, { borderColor: theme.hairline }]}>
    <Cover uri={people.profiles[did]?.avatar} size={36} round />
    <View style={styles.name}>
      <Text numberOfLines={1} style={{ color: theme.text, fontWeight: '700', fontSize: 15 * theme.scale }}>{name}</Text>
      <Text style={{ color: theme.muted, fontSize: 13 * theme.scale }}>{detail}</Text>
      {covers.length > 0 && <View style={[row, { gap: 4, paddingTop: 2 }]}>
        {covers.slice(0, 6).map(uri => <Cover key={uri} uri={people.track_info[uri]?.image} size={26} radius={4} />)}
      </View>}
    </View>
  </View>;
  return href ? <Link href={href} asChild>
    <Pressable accessibilityRole="link" accessibilityLabel={`${name}, ${detail}`}>{body}</Pressable>
  </Link> : body;
}

function Ranked({ title, rows, people }: {
  title: string; people: StatsPeople;
  rows: { uri: string; count: number; spoken: string; color: string; detail?: string; faces?: string[] }[];
}) {
  const theme = useAppearance();
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale * theme.scale > 1.35;
  if (!rows.length) return null;
  return <View style={styles.section}>
    <Heading>{title}</Heading>
    {rows.map(entry => {
      const info = people.track_info[entry.uri];
      const name = info?.title || 'untitled';
      return <Link key={entry.uri} href={{ pathname: '/track/[id]', params: { id: trackIdFromUri(entry.uri) } }} asChild>
        <Pressable accessibilityRole="link" accessibilityLabel={`${name}${info?.artist ? ` by ${info.artist}` : ''}, ${entry.spoken}`}
          style={{ ...styles.line, borderColor: theme.hairline }}>{/* one object: Link asChild drops a style array */}
          <Cover uri={info?.image} size={40} radius={6} />
          <View style={styles.name}>
            <Text numberOfLines={stacked ? undefined : 2} style={{ color: theme.text, fontWeight: '700', fontSize: 15 * theme.scale }}>{name}</Text>
            {entry.detail ? <Text numberOfLines={stacked ? undefined : 2} style={{ color: theme.muted, fontSize: 13 * theme.scale }}>{entry.detail}</Text> : null}
            {stacked && <Text style={{ color: entry.color, fontWeight: '700', fontSize: 13 * theme.scale }}>{entry.spoken}</Text>}
          </View>
          {!stacked && entry.faces && <View style={styles.faces}>{entry.faces.slice(0, 2).map((did, at) =>
            <View key={did} style={{ marginLeft: at ? -8 : 0 }}><Cover uri={people.profiles[did]?.avatar} size={22} round /></View>)}</View>}
          {!stacked && <Text style={[styles.count, { color: entry.color, fontSize: 15 * theme.scale }]}>{compactCount(entry.count)}</Text>}
        </Pressable>
      </Link>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  ranges: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18 },
  rangeTab: { minHeight: 44, justifyContent: 'center' },
  hero: { flexDirection: 'row', flexWrap: 'wrap', gap: 24 },
  figure: { flexGrow: 1, flexBasis: 140, gap: 2 },
  line: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 7 },
  name: { flex: 1, minWidth: 0, gap: 2 },
  faces: { flexDirection: 'row' },
  count: { minWidth: 28, textAlign: 'right', fontWeight: '700', fontVariant: ['tabular-nums'] },
});
