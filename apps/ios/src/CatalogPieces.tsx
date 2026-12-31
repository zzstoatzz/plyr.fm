import { OFFLINE, PlainError, sayFailure } from '@plyr/next-core/plain-error';
import { readableError } from '@plyr/next-core/api-errors';
import { useUnblocked, useUnblocks, useWithoutBlocked } from './moderation/blocking';
import { collectionArtwork } from '@plyr/next-core/artwork';
import { coverSources } from './cover-sources';
import { MusicNote as Music2, UserCircle as UserRound } from './icons';
import { Text } from './Text';
import { Link, type Href } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Animated, PixelRatio, Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import { ApiError, type ListSummary, type Page, type Track } from '@plyr/next-core/api';
import { Action, Copy } from './controls';
import { WaveLoading } from './WaveLoading';
import { compactCount } from './home-state';
import { useAppearance } from './appearance';
import { CompactRows } from './ActionRow';
import { artworkShadow, cardSurface } from './materials';
import { ExplicitMark } from './ExplicitMark';
import { stacked } from './stacked';
import { fade } from './motion';
import { LoadFailed } from './LoadFailed';

export type Play = (track: Track, queue?: Track[], label?: string) => void;
export type TrackActions = (track: Track) => ReactNode;
/** `gone` marks a load that found nothing there, where retrying will not help. */
type Result<T> = { data?: T; error?: string; gone?: boolean };

export function errorMessage(error: unknown) {
  return sayFailure(error, 'could not load the catalog.');
}

/** a screen's own words for a failed read, except with no connection, which every screen says the same way */
export function sayUnlessOffline(error: string | undefined, words: string) {
  return error && error !== OFFLINE ? words : error;
}

export function useResource<T>(load: () => Promise<T>, delay = 0, keepDataOnRetry = false) {
  const [result, setResult] = useState<Result<T>>({});
  const [attempt, setAttempt] = useState(0);
  const previousLoad = useRef(load);
  const unblocks = useUnblocks();
  const previousUnblocks = useRef(unblocks);
  const returning = useRef(false);
  // a read someone is waiting on hasn't answered: one started over it must still say if it fails
  const awaited = useRef(false);
  useEffect(() => {
    let current = true;
    const quiet = returning.current && !awaited.current;
    returning.current = false;
    awaited.current = !quiet;
    // after an unblock, what is shown stays up while the fuller answer loads
    if (previousLoad.current !== load || (!keepDataOnRetry && previousUnblocks.current === unblocks)) setResult({});
    previousLoad.current = load;
    previousUnblocks.current = unblocks;
    const timer = setTimeout(() => {
      void load().then(
        (data) => { if (!current) return; awaited.current = false; setResult({ data }); },
        (error: unknown) => {
          // a link that was never one of ours (400) is as gone as a deleted page: asking again can't help
          const gone = error instanceof ApiError && (error.status === 404 || error.status === 400);
          const failed = { error: gone && error.status === 400 ? readableError(404, undefined) : errorMessage(error), gone };
          if (!current) return;
          awaited.current = false;
          setResult(previous => quiet && !gone && previous.data !== undefined ? previous : failed);
        },
      );
    }, delay);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [load, delay, attempt, keepDataOnRetry, unblocks]);
  const data = useWithoutBlocked(result.data);
  // one identity for the hook's life: screens put retry in focus-effect deps, and a fresh one re-ran them on every render
  const again = useCallback(() => setAttempt((value) => value + 1), []);
  const retry = useCallback(() => { awaited.current = true; again(); }, [again]);
  /** Reads again on coming back to the page: if that fails, what was there stays up, unless it's gone. */
  const revisit = useCallback(() => { returning.current = true; again(); }, [again]);
  return { ...result, data, retry, revisit };
}

export function usePages<T>(load: (cursor?: string) => Promise<Page<T>>) {
  const [data, setData] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const busy = useRef(false);
  const continuation = useRef<string | undefined>(undefined);
  const done = useRef(false);
  const seen = useRef(new Set<string>());
  const depth = useRef(0);
  // the end of the list came into view while it was being read again
  const wanted = useRef(false);
  // the generation of the re-read under way, if there is one
  const rereading = useRef<number | undefined>(undefined);
  // a re-read asked for while a page was loading, run once that lands
  const owed = useRef(false);
  // a re-read since a save hasn't answered yet
  const awaited = useRef(false);
  const rereadOwed = useRef(() => {});
  const fetchPage = useCallback(async (next?: string) => {
    if (busy.current) return;
    busy.current = true;
    const request = generation.current;
    setLoading(true);
    setError(undefined);
    try {
      const page = await load(next);
      if (request !== generation.current) return;
      if (page.has_more && (!page.next_cursor || page.next_cursor === next || seen.current.has(page.next_cursor))) throw new PlainError('could not load more items');
      if (next) seen.current.add(next);
      continuation.current = page.has_more ? page.next_cursor ?? undefined : undefined;
      done.current = !page.has_more;
      depth.current = next ? depth.current + 1 : 1;
      setData((previous) => next ? [...previous, ...page.data] : page.data);
      setCursor(continuation.current);
    } catch (failure) {
      if (request === generation.current) setError(errorMessage(failure));
    } finally {
      if (request === generation.current) {
        busy.current = false;
        setLoading(false);
        rereadOwed.current();
      }
    }
  }, [load]);
  const reload = useCallback(() => {
    generation.current += 1;
    busy.current = false;
    owed.current = false;
    continuation.current = undefined;
    done.current = false;
    seen.current.clear();
    setData([]);
    setCursor(undefined);
    void fetchPage();
  }, [fetchPage]);
  useEffect(() => {
    reload();
    return () => {
      generation.current += 1;
      busy.current = false;
    };
  }, [reload]);
  /** Reads every loaded page again behind what's drawn, for coming back to a list: nothing shows unless the answer differs, and a failure leaves the list as it was. `changed` says so under the list when that fails, for after a save. */
  const revalidate = useCallback(async (changed = false) => {
    if (changed) awaited.current = true;
    // coming back again before a re-read lands starts it over: something may have changed since it asked
    const again = busy.current && rereading.current === generation.current;
    if (busy.current && !again) { owed.current = true; return; }
    owed.current = false;
    if (depth.current === 0) return fetchPage();
    busy.current = true;
    if (!again) wanted.current = false;
    const request = rereading.current = ++generation.current;
    try {
      const records: T[] = [];
      const cursors = new Set<string>();
      let next: string | undefined;
      for (let page = 0; page < depth.current; page++) {
        const result = await load(next);
        if (request !== generation.current) return;
        records.push(...result.data);
        if (next) cursors.add(next);
        next = result.has_more ? result.next_cursor ?? undefined : undefined;
        if (!next || cursors.has(next)) break;
      }
      seen.current = cursors;
      continuation.current = next;
      done.current = !next;
      setData(records);
      setCursor(next);
      setError(undefined);
    } catch (failure) {
      if (awaited.current && request === generation.current) setError(errorMessage(failure));
    } finally {
      if (request === generation.current) {
        busy.current = false;
        rereading.current = undefined;
        awaited.current = false;
        if (wanted.current && !done.current) void fetchPage(continuation.current);
        else setLoading(false);
      }
    }
  }, [load, fetchPage]);
  rereadOwed.current = () => { if (owed.current && depth.current) void revalidate(); };
  const unblocks = useUnblocks();
  const seenUnblocks = useRef(unblocks);
  useEffect(() => {
    if (seenUnblocks.current === unblocks) return;
    seenUnblocks.current = unblocks;
    void revalidate(true);
  }, [unblocks, revalidate]);
  // Swap in a fresh first page without clearing what's shown; resolves to that page, or undefined if it failed.
  const refresh = useCallback(async (): Promise<T[] | undefined> => {
    const request = ++generation.current;
    busy.current = true;
    try {
      const page = await load();
      if (request !== generation.current) return undefined;
      seen.current.clear();
      continuation.current = page.has_more ? page.next_cursor ?? undefined : undefined;
      done.current = !page.has_more;
      depth.current = 1;
      setData(page.data);
      setCursor(continuation.current);
      setError(undefined);
      return page.data;
    } catch {
      return undefined;
    } finally {
      if (request === generation.current) {
        busy.current = false;
        setLoading(false);
        rereadOwed.current();
      }
    }
  }, [load]);
  const more = useCallback(() => {
    if (done.current) return;
    if (!busy.current) return void fetchPage(continuation.current);
    if (rereading.current !== generation.current) return;
    wanted.current = true;
    setLoading(true);
  }, [fetchPage]);
  return { data: useUnblocked(data), cursor, error, loading, reload, revalidate, refresh, more };
}

export function Heading({ children, main = false, center = false }: { children: ReactNode; main?: boolean; center?: boolean }) {
  const colors = useAppearance();
  return <Text accessibilityRole="header" aria-level={main ? 1 : 2} style={[main ? styles.title : styles.heading, { color: colors.text, fontFamily: colors.fontFamily, fontSize: (main ? 28 : 20) * colors.scale,
    textAlign: center ? 'center' : undefined, textShadowColor: colors.dark ? '#00000073' : '#00000014', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 }]}>{children}</Text>;
}

export function Button(props: Parameters<typeof Action>[0]) {
  return <Action {...props} />;
}

const revealed = new Set<string>();

/** True around covers that are out of sight: iOS loads four images at a time, in the order they ask, so these ask once they're near. */
export const CoverWaits = createContext(false);

export function Cover({ uri, size = 48, round = false, radius = 8, instant = false, onSettle }: {
  uri?: string | null; size?: number; round?: boolean; radius?: number; instant?: boolean;
  /** Called once the image is fully visible, or once every rendition failed and the placeholder shows. */
  onSettle?: () => void;
}) {
  const colors = useAppearance();
  const waits = useContext(CoverWaits);
  const asked = useRef(false);
  if (!waits) asked.current = true;
  const sources = coverSources(uri, size, PixelRatio.get());
  // A resized or thumbnail rendition that fails falls back to the original, and the first rendition
  // is asked for once more past any cached failure, before the placeholder.
  const [failed, setFailed] = useState<{ uri?: string | null; count: number }>({ count: 0 });
  const attempt = failed.uri === uri ? failed.count : 0;
  const reloading = sources.length > 0 && attempt === sources.length;
  // a distinct URL, since iOS answers the same one from a cached failure whatever the cache policy
  const source = reloading ? `${sources[0]}${sources[0].includes('?') ? '&' : '?'}retry=1` : sources[attempt];
  const opacity = useRef(new Animated.Value(instant || source && revealed.has(source) ? 1 : 0)).current;
  const borderRadius = round ? size / 2 : radius;
  const style = { width: size, height: size, borderRadius, backgroundColor: colors.raised, ...(size >= 100 && !round ? artworkShadow(colors) : {}) };
  const reveal = () => {
    if (source) revealed.add(source);
    fade(opacity, 1, 'calm', { reduce: colors.reduceMotion }).start(() => onSettle?.());
  };
  const fail = () => {
    const count = (failed.uri === uri ? failed.count : 0) + 1;
    setFailed({ uri, count });
    if (count > sources.length) onSettle?.();
  };
  if (source && !asked.current) return <View style={style} />;
  return source ? <View style={style}>
    <Animated.Image accessibilityIgnoresInvertColors source={{ uri: source, cache: reloading ? 'reload' : 'default' }} style={{ width: size, height: size, borderRadius, opacity }} onLoad={reveal} onError={fail} />
  </View> : <View style={[style, { alignItems: 'center', justifyContent: 'center' }]}>
    {round ? <UserRound size={size * 0.38} color={colors.muted} /> : <Music2 size={size * 0.32} color={colors.muted} />}
  </View>;
}

export function Row({
  title, subtitle, meta, image, href, onPress, action, round = false, onNavigate, rowRef, explicit = false,
}: {
  title: string; explicit?: boolean; subtitle?: string | null; meta?: ReactNode; image?: string | null; action?: ReactNode; round?: boolean; onNavigate?: () => void;
  rowRef?: Ref<ViewInstance>;
} & ({ href: Href; onPress?: never } | { href?: never; onPress: () => void })) {
  const colors = useAppearance();
  const compact = useContext(CompactRows);
  const role = href ? 'link' : 'button';
  const stack = colors.large && !compact;
  // a row whose meta has its own controls lets VoiceOver reach them: the words are the row's link, not the whole row
  const body = <Pressable accessible={!meta} accessibilityRole={role} onPress={href ? onNavigate : onPress} style={StyleSheet.flatten([styles.rowLink, stack && stacked.row])}>
    <Cover uri={image} round={round} size={compact ? 32 : colors.grow(48)} />
    <View style={[styles.rowText, stack && stacked.words]}>
      <View accessible={!!meta} accessibilityRole={meta ? role : undefined} style={{ gap: 3 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text numberOfLines={1} style={[styles.rowTitle, { flexShrink: 1, color: colors.text, fontFamily: colors.fontFamily, fontSize: (compact ? 14 : 16) * colors.scale }]}>{title}</Text>
          {explicit && <ExplicitMark size={compact ? 12 : 14} />}
        </View>
        {subtitle ? <Text numberOfLines={1} style={{ color: colors.muted, fontFamily: colors.fontFamily, fontSize: (compact ? 12.5 : 14) * colors.scale }}>{subtitle}</Text> : null}
      </View>
      {meta}
    </View>
  </Pressable>;
  return <View ref={rowRef} style={compact ? styles.compactRow : [styles.row, cardSurface(colors), stack && { paddingRight: 12 }]}>
    {href ? <Link href={href} asChild>{body}</Link> : body}
    {stack && action ? <View style={stacked.corner}>{action}</View> : action}
  </View>;
}

export { artistName } from '@plyr/next-core/artist-name';

/** Plays and likes for a row; pass the shared like count (useTrackLike) so a like shows here the moment it is made. */
export function trackMeta(track: Track, likes = track.metrics.like_count) {
  const plays = track.metrics.play_count;
  return `${compactCount(plays)} ${plays === 1 ? 'play' : 'plays'}` + (likes > 0 ? ` · ${compactCount(likes)} ${likes === 1 ? 'like' : 'likes'}` : '');
}

export function trackCount(count: number) {
  return `${count} ${count === 1 ? 'track' : 'tracks'}`;
}

/**
 * A list whose members all point at deleted or unresolvable tracks has nothing to
 * play, so listeners never see it; production hides these too. Owners still see
 * them (`includeEmpty`) so they can edit or remove them.
 */
export function ListRows({ lists, includeEmpty = false }: { lists: ListSummary[]; includeEmpty?: boolean }) {
  const shown = includeEmpty ? lists : lists.filter(list => list.metrics.available_count > 0);
  return <View style={styles.rows}>{shown.map((list) => <Row
    key={list.id}
    href={{
      pathname: list.object === 'album' ? '/album/[id]' : '/playlist/[id]',
      params: { id: list.id },
    }}
    title={list.metadata.name ?? 'untitled'}
    subtitle={(list.record.uri.includes('/space/') ? 'only you · ' : '') + (list.metrics.available_count > 0 ? trackCount(list.metrics.available_count) : 'no playable tracks')}
    image={collectionArtwork(list)}
  />)}</View>;
}

export function Status({ loading, error, retry, empty }: { loading?: boolean; error?: string; retry?: () => void; empty?: string }) {
  if (loading) return <WaveLoading label="Loading catalog" />;
  if (error) return retry ? <LoadFailed message={error} retry={retry} /> : <Copy live>{error}</Copy>;
  return empty ? <Copy>{empty}</Copy> : null;
}

const styles = StyleSheet.create({
  group: { gap: 7 },
  title: { fontWeight: '800', letterSpacing: -0.8 },
  heading: { fontWeight: '700', marginTop: 5, textTransform: 'lowercase' },
  rows: { gap: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, paddingLeft: 12, paddingRight: 4 },
  compactRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, borderRadius: 8 },
  rowLink: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { fontWeight: '600' },
});
