import { TrackRows } from './TrackRows';
import { useAppearance } from './appearance';
import { catalogRevision, type CatalogScope } from '@plyr/next-core/catalog/changes';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { api } from './api-client';
import { type Artist, type ListSummary, type Page, type Track } from '@plyr/next-core/api';
import { profileSections, sectionPage, type ProfileSection } from '@plyr/next-core/catalog/profile-sections';
import { pathPart } from '@plyr/next-core/site-paths';
import { useAuth } from './auth';
import { Action, Copy } from './controls';
import { ListRows, Status, usePages, useResource, type Play } from './CatalogPieces';
import { useOnlyYou } from './collections/only-you';
import { Choice } from './AccountPieces';
import { shareLink } from './ShareLink';
import { ArtistHero } from './ArtistHero';
import { useTabs } from './behaviors/use-tabs';
import { LoadMore } from './LoadMore';
import { Sheet } from './Sheet';
import { ReportForm, reportTitle } from './moderation/ReportForm';
import { BlockRow, ReportRow } from './moderation/SafetyRows';
import { useBlocked } from './moderation/blocking';
import { BlockedNotice } from './moderation/BlockedNotice';
import { LoadFailed } from './LoadFailed';

type Section = ProfileSection;
const nothing: Page<Track> = { object: 'list', data: [], has_more: false };
const open = (list: ListSummary) => list.metrics.available_count > 0;

/** Whether this account's records of a kind were written here since the last time it was asked. */
function useEdits(did: string | undefined, scope: CatalogScope) {
  const now = did ? catalogRevision(did, scope) : 0;
  const seen = useRef({ did, revision: now });
  if (seen.current.did !== did) seen.current = { did, revision: now };
  return useCallback(() => {
    const revision = did ? catalogRevision(did, scope) : 0;
    const edited = seen.current.revision !== revision;
    seen.current = { did, revision };
    return edited;
  }, [did, scope]);
}

export function ArtistProfile({ handle, onPlay }: { handle: string; onPlay: Play }) {
  const load = useCallback(() => api.artist(handle), [handle]);
  const result = useResource(load, 0, true);
  // coming back from edit profile brings the page's choices with it
  const visited = useRef(false);
  const edits = useEdits(result.data?.did, 'profile');
  const focus = useRef({ edits, ...result });
  focus.current = { edits, ...result };
  useFocusEffect(useCallback(() => {
    // after a save, a failure has to say so: what's on the page is the old version
    const { edits, retry, revisit } = focus.current;
    if (visited.current) (edits() ? retry : revisit)();
    visited.current = true;
  }, []));
  if (!result.data) return <Status loading={!result.error} error={result.error} retry={result.gone ? undefined : result.retry} />;
  return <ArtistCatalog key={result.data.did} artist={result.data} onPlay={onPlay} />;
}

function useArtistCatalog(did: string, fetchLikes: boolean) {
  const loadTracks = useCallback((cursor?: string) => api.tracks({ artist_did: did, limit: 50, cursor }), [did]);
  const loadAlbums = useCallback((cursor?: string) => api.albums(did, { limit: 30, cursor }), [did]);
  const loadPlaylists = useCallback((cursor?: string) => api.playlists({ owner_did: did, limit: 30, cursor }), [did]);
  const loadLikes = useCallback((cursor?: string) => fetchLikes ? api.actorLikes(did, { limit: 50, cursor }) : Promise.resolve(nothing), [did, fetchLikes]);
  const loadMetrics = useCallback(() => api.artistMetrics(did), [did]);
  return {
    tracks: usePages(loadTracks), albums: usePages(loadAlbums),
    playlists: usePages(loadPlaylists), likes: usePages(loadLikes), metrics: useResource(loadMetrics),
  };
}

function ArtistCatalog({ artist, onPlay }: { artist: Artist; onPlay: Play }) {
  const auth = useAuth();
  const showLikes = artist.show_liked_on_profile === true;
  const owner = auth.ready && auth.did === artist.did;
  const { tracks, albums, playlists, likes, metrics } = useArtistCatalog(artist.did, auth.ready && (owner || showLikes));
  const [section, setSection] = useState<Section>();
  const [asVisitor, setAsVisitor] = useState(false);
  const shown = profileSections({
    authReady: auth.ready, owner, asVisitor, showLikes, requested: section,
    pages: { tracks: sectionPage(tracks), albums: sectionPage(albums, open), playlists: sectionPage(playlists, open), likes: sectionPage(likes) },
  });
  const selected = shown.selected ?? 'tracks';
  const ownerView = owner && !asVisitor;
  // your only-you playlists, on your own page for you alone; never in what visitors see or count
  const hidden = useOnlyYou(auth);
  const visited = useRef(false);
  const revalidateAlbums = albums.revalidate;
  const albumEdits = useEdits(artist.did, 'collections');
  useFocusEffect(useCallback(() => {
    if (visited.current) void revalidateAlbums(albumEdits());
    visited.current = true;
  }, [albumEdits, revalidateAlbums]));
  const catalogTabs = useTabs({ label: 'Artist catalog', value: selected, onChange: setSection });
  const theme = useAppearance();
  const name = artist.display_name || artist.handle;
  const [menu, setMenu] = useState<'options' | 'report'>();
  const blocked = useBlocked().has(artist.did);
  const signedInOther = !!auth.did && auth.did !== artist.did;
  return <>
    <ArtistHero artist={artist} tracks={tracks.data} metrics={blocked ? null : metrics.data ?? null} owner={auth.did === artist.did}
      onPlay={(track, queue) => onPlay(track, queue, name)}
      onShare={() => void shareLink(`/u/${pathPart(artist.handle || artist.did)}`)}
      onMore={signedInOther ? () => setMenu('options') : undefined}
      footer={metrics.error ? <LoadFailed what="totals" retry={metrics.retry} /> : null} />
    {menu === 'options' && <Sheet title={name} close={() => setMenu(undefined)}>
      <ReportRow label={`report ${name}`} onPress={() => setMenu('report')} />
      <BlockRow did={artist.did} name={name} done={() => setMenu(undefined)} />
    </Sheet>}
    {menu === 'report' && <Sheet title={reportTitle('artist', name)} close={() => setMenu(undefined)}>
      <ReportForm subject={artist.did} kind="artist" name={name} owner={name} done={() => setMenu(undefined)} />
    </Sheet>}
    {blocked ? <BlockedNotice did={artist.did} name={name} inline /> : <>
    {owner && <View style={styles.actions}>
      <Choice label="you" selected={!asVisitor} onPress={() => setAsVisitor(false)} />
      <Choice label="visitors" selected={asVisitor} onPress={() => setAsVisitor(true)} />
    </View>}
    {shown.invite && <View style={[styles.invite, { borderColor: theme.line }]}>
      <Copy>{shown.invite.kind === 'nothing' ? 'visitors see your profile, nothing else yet.' : 'only you see your likes here.'}</Copy>
      <Action label={shown.invite.hasLikes ? 'show your likes on your page' : 'choose what your page shows'} href="/edit-profile" />
    </View>}
    {!shown.ready ? <Status loading /> : shown.selected && <>
    <View style={[styles.tabsRule, { borderColor: theme.hairline }]}><ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
      <View {...catalogTabs.list} style={styles.tabs}>
        {shown.sections.map(value => <Choice key={value} {...catalogTabs.tab(value)} />)}
      </View>
    </ScrollView></View>
    <View {...catalogTabs.panel(selected)} style={styles.panel}>
      {selected === 'tracks' && <>
        <TrackRows tracks={tracks.data} onPlay={(track, queue) => onPlay(track, queue, name)} />
        <PageStatus page={tracks} label="tracks" />
      </>}
      {selected === 'albums' && <>{ownerView && <Action primary label="New album" href="/create-album" />}<ListRows lists={albums.data} includeEmpty={ownerView} /><PageStatus page={albums} label="albums" /></>}
      {selected === 'playlists' && <><ListRows lists={ownerView ? [...hidden.data, ...playlists.data] : playlists.data} includeEmpty={ownerView} /><PageStatus page={playlists} label="playlists" alsoShown={ownerView && hidden.data.length > 0} /></>}
      {selected === 'likes' && <>
        <TrackRows tracks={likes.data} onPlay={(track, queue) => onPlay(track, queue, `liked by ${name}`)} />
        <PageStatus page={likes} label="likes" />
      </>}
    </View>
    </>}
    </>}
  </>;
}

function PageStatus<T>({ page, label, alsoShown = false }: { page: ReturnType<typeof usePages<T>>; label: string; alsoShown?: boolean }) {
  return <>
    <Status loading={page.loading} error={page.error} retry={page.more} empty={!page.data.length && !alsoShown ? `no ${label} yet.` : undefined} />
    <LoadMore more={page.cursor} loading={page.loading} error={page.error} load={page.more} />
  </>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  tabsRule: { borderBottomWidth: StyleSheet.hairlineWidth },
  tabs: { flexDirection: 'row', gap: 6 },
  panel: { gap: 12 },
  invite: { gap: 8, padding: 14, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
});
