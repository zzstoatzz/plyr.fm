import type { Href } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowSquareOut, CaretDown, CaretRight as ChevronRight, CaretUp, Disc, Play } from './icons';
import { Linking, Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import { shortDate } from '@plyr/next-core/dates';
import { offerLabel } from '@plyr/next-core/selling';
import { boughtCount, boughtLine, buyerName, storeCheckout, type TrackBuyers } from '@plyr/next-core/track-buyers';
import { tagColors } from '@plyr/next-core/tag-colors';
import { Pill } from './HeroPieces';
import { toast } from './toast';
import { useTrackSelling } from './selling/use-selling';
import { useBuyLinks } from './selling/storefront';
import type { Track } from '@plyr/next-core/api';
import { isPrivateTrack } from '@plyr/next-core/track-access';
import { useAppearance } from './appearance';
import { trackBuyers, trackTags } from './track-extras';
import { Cover, Row, artistName } from './CatalogPieces';
import { Prose, Text } from './Text';
import { PlayingWave } from './PlayingWave';
import { AccessSummary } from './access/AccessSummary';
import { clock, currentChapter, parseChapters, type Chapter } from '@plyr/next-core/chapters';
import { compactCount } from './home-state';
import { likes as likeState, useLikers, useTrackLike } from './likes';
import { Sheet, type Anchor } from './Sheet';
import { People } from './TrackLikes';
import { useAlbumId } from './use-album-id';

const SHOWN = 7;

export function NowPlayingDetails({ track, plays, navigate, position, playing, seek }: {
  track: Track; plays: number; navigate: (target: Href) => void; position: number; playing: boolean; seek?: (seconds: number) => void;
}) {
  const theme = useAppearance();
  const body = { color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, lineHeight: 22 * theme.scale } as const;
  const quiet = { color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, lineHeight: 20 * theme.scale } as const;
  const { profile } = track.artist;
  const privateTrack = isPrivateTrack(track);
  const duration = track.metadata.duration_seconds || 0;
  const { chapters, prose } = useMemo(() => parseChapters(track.metadata.description, duration), [track.metadata.description, duration]);

  return <View>
    <View testID="now-playing-artist" style={[styles.section, { borderColor: theme.line }]}>
      <View >
        <Pressable accessibilityRole="link" accessibilityLabel={`Artist: ${artistName(track)}`}
          onPress={() => navigate(`/u/${encodeURIComponent(profile.handle || track.artist.did)}`)}
          style={({ pressed }) => [styles.artist, { backgroundColor: pressed ? theme.hover : 'transparent' }]}>
          <Cover uri={profile.avatar_url} size={56} round />
          <View style={styles.text}>
            <Text numberOfLines={1} style={{ ...body, fontSize: 17 * theme.scale, fontWeight: '700' }}>{profile.display_name || profile.handle}</Text>
            {!!profile.handle && <Text numberOfLines={1} style={quiet}>@{profile.handle}</Text>}
          </View>
          <ChevronRight size={20} color={theme.muted} />
        </Pressable>
      </View>
      {profile.bio ? <Prose links testID="now-playing-artist-bio" numberOfLines={4} style={{ ...body, color: theme.muted }}>{profile.bio}</Prose> : null}
    </View>
    <View testID="now-playing-about" style={[styles.about, { borderColor: theme.line }]}>
      {!privateTrack && <Facts track={track} plays={plays} />}
      {privateTrack ? <View>
        <Pressable accessibilityRole="link" accessibilityLabel={`About ${track.metadata.title}`} onPress={() => navigate(`/track/${track.id}`)}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.open, { backgroundColor: pressed || hovered ? theme.hover : theme.raised, borderColor: theme.border }]}>
          <Text style={{ ...body, fontWeight: '600' }}>about this track</Text>
          <ArrowRight size={16} color={theme.text} />
        </Pressable>
      </View> : <>
        <Tags track={track} navigate={navigate} />
        <Buy track={track} navigate={navigate} />
      </>}
      {prose ? <Prose links style={body}>{prose}</Prose> : null}
      <AccessSummary track={track} style={quiet} />
      {chapters.length > 0 && <Text accessibilityRole="header" aria-level={2} style={{ ...body, fontWeight: '700' }}>tracklist <Text style={{ ...body, color: theme.faint }}>{chapters.length}</Text></Text>}
      {chapters.length > 0 && <Chapters chapters={chapters} position={position} playing={playing} seek={seek} />}
    </View>
  </View>;
}

/** The track's tags; each opens home filtered to it. Now playing and the track page both show them. */
export function Tags({ track, navigate, centered, testID = 'now-playing-tags' }: { track: Track; navigate: (target: Href) => void; centered?: boolean; testID?: string }) {
  const theme = useAppearance();
  const [fetched, setFetched] = useState<{ id: string; tags: string[] }>();
  useEffect(() => {
    if (track.metadata.tags != null) return;
    let live = true;
    trackTags.load(track.id).then(tags => { if (live) setFetched({ id: track.id, tags }); }, () => {});
    return () => { live = false; };
  }, [track.id, track.metadata.tags]);
  const tags = track.metadata.tags ?? (fetched?.id === track.id ? fetched.tags : trackTags.peek(track.id) ?? []);
  if (!tags.length) return null;
  return <View testID={testID} style={[styles.tags, centered && styles.centered]}>
    {tags.map(name => {
      const palette = tagColors(name, theme.background, false);
      return <Pressable key={name} accessibilityRole="link" accessibilityLabel={`Tracks tagged ${name}`} onPress={() => navigate({ pathname: '/', params: { tag: name } })} style={styles.tagTarget}>
        <View style={[styles.tag, { borderColor: palette.borderColor }]}>
          <Text numberOfLines={1} style={{ color: palette.color, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{name}</Text>
        </View>
      </Pressable>;
    })}
  </View>;
}

/** The buy link (the artist's own, else the store their receipt rule names) and, beside it, who bought the track. */
function Buy({ track, navigate }: { track: Track; navigate: (target: Href) => void }) {
  const theme = useAppearance();
  const { offer: listed } = useTrackSelling(track);
  const buyers = useTrackBuyers(track.id);
  const [open, setOpen] = useState(false);
  const store = storeCheckout(buyers?.goods ?? []);
  const checkout = !useBuyLinks() ? undefined : listed ? { url: listed.url, label: offerLabel(listed) } : store ? { url: store.url, label: `on ${store.store}` } : undefined;
  const people = buyers?.data ?? [];
  if (!checkout && !people.length) return null;
  return <View style={styles.buy}>
    {checkout && <Pill outline role="link" icon={<ArrowSquareOut size={18 * theme.scale} color={theme.accent} />} label={`buy · ${checkout.label}`}
      accessibilityLabel={`Buy ${track.metadata.title}, ${checkout.label}, opens your browser`}
      onPress={() => void Linking.openURL(checkout.url).catch(() => toast.error('couldn’t open that link'))} />}
    {people.length > 0 && <Pressable testID="now-playing-bought" accessibilityRole="button" accessibilityLabel={`${boughtLine(people.length)}, see who`} onPress={() => setOpen(true)} style={styles.bought}>
      <View style={styles.faces}>{people.slice(0, 3).map((person, index) =>
        <View key={person.did} style={[styles.face, { borderRadius: 14, marginLeft: index ? -8 : 0, borderColor: theme.background }]}><Cover uri={person.profile?.avatar_url} size={24} round instant /></View>)}</View>
      <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14.5 * theme.scale }}><Text style={{ color: theme.text, fontWeight: '700' }}>{boughtCount(people.length)}</Text> bought this</Text>
    </Pressable>}
    {open && <Sheet title="bought by" close={() => setOpen(false)}>
      {people.map(person => <Row key={person.did} round image={person.profile?.avatar_url} title={buyerName(person)}
        subtitle={person.profile?.handle ? `@${person.profile.handle}` : undefined}
        onPress={() => { setOpen(false); navigate(`/u/${encodeURIComponent(person.profile?.handle || person.did)}`); }} />)}
    </Sheet>}
  </View>;
}

/** who bought this track, cached for the session; quiet on failure */
function useTrackBuyers(id: string): TrackBuyers | undefined {
  const [found, setFound] = useState<{ id: string; buyers: TrackBuyers }>();
  useEffect(() => {
    let live = true;
    trackBuyers.load(id).then(buyers => { if (live) setFound({ id, buyers }); }, () => {});
    return () => { live = false; };
  }, [id]);
  return found?.id === id ? found.buyers : trackBuyers.peek(id);
}

/** The album under the artist; a plain label when the artist has no album record by that name. */
export function AlbumLink({ track, navigate }: { track: Track; navigate: (target: Href) => void }) {
  const theme = useAppearance();
  const id = useAlbumId(track);
  const name = track.metadata.album;
  const text = (hovered?: boolean) => ({ color: hovered ? theme.text : theme.muted, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, textDecorationLine: hovered ? 'underline' : 'none' } as const);
  const content = (hovered?: boolean) => <>
    <View><Disc size={16 * theme.scale} color={hovered ? theme.text : theme.muted} /></View>
    <Text numberOfLines={1} style={text(hovered)}>{name}</Text>
  </>;
  if (!id) return <View style={styles.album}>{content()}</View>;
  return <Pressable testID="now-playing-album" accessibilityRole="link" accessibilityLabel={`Album: ${name}`} onPress={() => navigate({ pathname: '/album/[id]', params: { id } })} style={styles.album}>
    {({ hovered }: { pressed: boolean; hovered?: boolean }) => content(hovered)}
  </Pressable>;
}

/** Plays, likes (with who), when it was added and how long it runs, labelled like the columns of a track list. */
function Facts({ track, plays }: { track: Track; plays: number }) {
  const theme = useAppearance();
  const { count: likes } = useTrackLike(track);
  const label = { color: theme.faint, fontSize: 11.5 * theme.scale, fontWeight: '700', letterSpacing: 0.7, textTransform: 'uppercase' } as const;
  const value = { color: theme.text, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, fontWeight: '700', fontVariant: ['tabular-nums'] } as const;
  const date = shortDate(track.metadata.created_at);
  const facts = [
    { label: 'plays', value: <Text accessibilityLabel={`${plays} ${plays === 1 ? 'play' : 'plays'}`} style={value}>{compactCount(plays)}</Text> },
    { label: 'likes', value: <Likers track={track} count={likes} style={value} /> },
    ...date ? [{ label: 'added', value: <Text style={value}>{date}</Text> }] : [],
    ...track.metadata.duration_seconds ? [{ label: 'length', value: <Text style={value}>{clock(track.metadata.duration_seconds)}</Text> }] : [],
  ];
  return <View testID="now-playing-facts" style={[styles.facts, { borderColor: theme.hairline }]}>
    {facts.map(fact => <View key={fact.label} style={styles.fact}>
      <Text aria-hidden style={label}>{fact.label}</Text>
      {fact.value}
    </View>)}
  </View>;
}

function Likers({ track, count, style }: { track: Track; count: number; style: object }) {
  const theme = useAppearance();
  const [open, setOpen] = useState<Anchor>();
  const cell = useRef<ViewInstance>(null);
  const faces = useLikers(track).people.slice(0, 3);
  useEffect(() => { void likeState.loadLikers(track); }, [track]);
  if (!count) return <Text style={style}>0</Text>;
  return <View ref={cell} >
    <Pressable accessibilityRole="button" accessibilityLabel={`See who liked ${track.metadata.title}, ${count} ${count === 1 ? 'like' : 'likes'}`}
      onPress={() => cell.current?.measureInWindow((x, y, width, height) => setOpen({ x, y, width, height }))} style={styles.likers}>
      {({ hovered }: { pressed: boolean; hovered?: boolean }) => <>
        <Text style={[style, hovered ? { textDecorationLine: 'underline' } : null]}>{compactCount(count)}</Text>
        {faces.length > 0 && <View style={styles.faces}>{faces.map((face, index) =>
          <View key={face.did} style={[styles.face, { marginLeft: index ? -6 : 0, borderColor: theme.background }]}><Cover uri={face.profile?.avatar_url} size={18} round instant /></View>)}</View>}
      </>}
    </Pressable>
    {open && <Sheet title="liked by" anchor={open} close={() => setOpen(undefined)}><People track={track} close={() => setOpen(undefined)} /></Sheet>}
  </View>;
}

/** A tracklist read from the description. Each line jumps there; the playing one is marked. */
export function Chapters({ chapters, position, playing, seek }: { chapters: Chapter[]; position: number; playing: boolean; seek?: (seconds: number) => void }) {
  const theme = useAppearance();
  const [all, setAll] = useState(false);
  const now = currentChapter(chapters, position);
  const shown = all || chapters.length <= SHOWN + 1 ? chapters : chapters.slice(0, Math.max(SHOWN, now + 1));
  const text = { fontFamily: theme.fontFamily, fontSize: 14 * theme.scale } as const;
  const stamp = (chapters[chapters.length - 1].start >= 3600 ? 52 : 38) * theme.scale;
  return <View testID="now-playing-chapters" style={styles.chapters}>
    {shown.map((chapter, index) => {
      const current = index === now;
      return <View key={chapter.start} ><Pressable accessibilityRole="button" accessibilityLabel={`Jump to ${clock(chapter.start)}, ${chapter.label}`}
        aria-current={current ? 'true' : undefined} disabled={!seek} onPress={() => seek?.(chapter.start)}
        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.chapter, { backgroundColor: current ? theme.accent + '1f' : hovered && seek ? theme.hover : 'transparent' }]}>
        {({ hovered }: { pressed: boolean; hovered?: boolean }) => <>
          <Text style={[text, styles.stamp, { width: stamp, color: current ? theme.accent : theme.faint, fontSize: 13 * theme.scale }]}>{clock(chapter.start)}</Text>
          <Text numberOfLines={1} style={[text, { flex: 1, color: current ? theme.accent : theme.text, fontWeight: '600' }]}>
            {chapter.title}{chapter.artist ? <Text style={[text, { color: theme.muted, fontWeight: '400' }]}> · {chapter.artist}</Text> : null}
          </Text>
          {current && playing ? <PlayingWave size={16} color={theme.accent} /> : hovered && seek ? <Play size={14} weight="fill" color={theme.muted} /> : null}
        </>}
      </Pressable></View>;
    })}
    {shown.length < chapters.length || all ? <View  style={{ alignSelf: 'flex-start' }}>
      <Pressable accessibilityRole="button" onPress={() => setAll(!all)} style={styles.link}>
        <Text style={{ ...text, color: theme.muted }}>{all ? 'show less' : `show all ${chapters.length}`}</Text>
        {all ? <CaretUp size={14} color={theme.muted} /> : <CaretDown size={14} color={theme.muted} />}
      </Pressable>
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  section: { paddingVertical: 20, gap: 12, borderTopWidth: StyleSheet.hairlineWidth },
  about: { paddingVertical: 4, gap: 14 },
  artist: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, borderRadius: 10, marginHorizontal: -6, paddingHorizontal: 6 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  facts: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  fact: { gap: 4 },
  likers: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 },
  faces: { flexDirection: 'row' },
  face: { borderWidth: 2, borderRadius: 11 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, minWidth: 44 },
  open: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 48, borderRadius: 12, borderWidth: 1 },
  album: { alignSelf: 'flex-start', maxWidth: '100%', minHeight: 28, flexDirection: 'row', alignItems: 'center', gap: 8 },
  chapters: { marginTop: -10 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6, marginVertical: -8 },
  centered: { justifyContent: 'center' },
  tagTarget: { minHeight: 44, maxWidth: '100%', justifyContent: 'center' },
  tag: { minHeight: 30, borderRadius: 16, borderWidth: 1, paddingHorizontal: 12, justifyContent: 'center' },
  buy: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 6, maxWidth: '100%' },
  bought: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  chapter: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 36, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 8 },
  stamp: { textAlign: 'right', fontVariant: ['tabular-nums'] },
});
