import { Heart } from './icons';
import { HEADER_SCALE, Text } from './Text';
import { Link } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { type Track } from '@plyr/next-core/api';
import { Cover, Row } from './CatalogPieces';
import { useAuth } from './auth';
import { ActionRow } from './ActionRow';
import { Sheet } from './Sheet';
import { WaveLoading } from './WaveLoading';
import { useAppearance } from './appearance';
import { toast } from './toast';
import { LikeHeart } from './LikeHeart';
import { likes, useLikers, useTrackLike } from './likes';
import { LoadMore } from './LoadMore';
import { LoadFailed } from './LoadFailed';
import { compactCount } from './home-state';

/** A heart that likes and, unless there is no room (`iconOnly`), the number beside it that says who. `row` is the stats line of a track row. */
export function TrackLikes({ track, faces = 0, returnTo, menu = false, iconOnly = false, row = false, beside = false, onNavigate }: { track: Track; /** how many of them to show beside the number */ faces?: number; returnTo?: string; menu?: boolean; iconOnly?: boolean; row?: boolean; /** hang the number off the heart, so an even row of icons stays even */ beside?: boolean; onNavigate?: () => void }) {
  const [open, setOpen] = useState(false);
  const auth = useAuth();
  const theme = useAppearance();
  const heart = useRowHeart();
  // a bigger number needs the faces' room, until the large sizes, where the two have a line of their own
  const shown = useWindowDimensions().fontScale * theme.scale > HEADER_SCALE && !theme.large ? 0 : faces;
  const people = useLikers(track).people.slice(0, shown);
  useEffect(() => { if (shown) void likes.loadLikers(track); }, [shown, track]);
  const { count } = useTrackLike(track);
  const label = `${count} ${count === 1 ? 'like' : 'likes'}`;
  return <>
    <View testID="track-like-controls" style={menu ? undefined : { flexDirection: 'row', alignItems: 'center' }}>
      {auth.did && auth.rpc ? <LikeButton key={`${auth.did}:${track.record.uri}`} track={track} menu={menu} row={row} onSlid={onNavigate} /> : menu ? <ActionRow icon={Heart} label="sign in to like" href={{ pathname: '/login', params: { return_to: returnTo ?? `/track/${track.id}` } }} onPress={onNavigate} /> :
        <Link href={{ pathname: '/login', params: { return_to: returnTo ?? `/track/${track.id}` } }} asChild>
          <Pressable accessibilityRole="link" accessibilityLabel="sign in to like" hitSlop={row ? rowSlop : undefined} style={row ? { ...rowTarget, width: heart } : target}>
            <Heart size={row ? heart : theme.grow(21)} color={row ? theme.faint : theme.muted} />
          </Pressable>
        </Link>}
      {!menu && !iconOnly && count > 0 && <Pressable accessibilityRole="button" accessibilityLabel={`See ${label}`} onPress={() => setOpen(true)} hitSlop={row ? countSlop : undefined}
        style={row ? [countInRow, theme.large && { paddingLeft: 10 }] : [countTarget, beside && { position: 'absolute', left: besideIcon(theme.grow(21)) }]}>
        <Text numberOfLines={1} maxFontSizeMultiplier={beside ? BESIDE_SCALE : undefined} style={{ color: row ? theme.faint : theme.muted, fontSize: (row ? 12 : 14) * theme.scale, fontVariant: ['tabular-nums'] }}>{compactCount(count)}</Text>
        {people.length > 0 && <View style={{ flexDirection: 'row' }}>{people.map((face, index) =>
          <View key={face.did} style={{ borderWidth: 2, borderRadius: theme.grow(22) / 2 + 2, borderColor: theme.background, marginLeft: index ? -8 : 0 }}><Cover uri={face.profile?.avatar_url} size={theme.grow(22)} round instant /></View>)}</View>}
      </Pressable>}
    </View>
    {open && <Sheet title="liked by" close={() => setOpen(false)}><People track={track} close={() => setOpen(false)} /></Sheet>}
  </>;
}

/** A row's heart grows with its words, as far as the other icons do. */
function useRowHeart() {
  return Math.round(13 * Math.min(useWindowDimensions().fontScale * useAppearance().scale, 1.6));
}

/** The stats line of a track row: plays, then a heart that likes with the number that says who. */
export function TrackStats({ track, returnTo }: { track: Track; returnTo?: string }) {
  const theme = useAppearance();
  const plays = track.metrics.play_count;
  return <View pointerEvents="box-none" style={{ flexDirection: 'row', flexWrap: theme.large ? 'wrap' : undefined, alignItems: 'center', gap: 14, rowGap: 0 }}>
    <Text numberOfLines={1} style={{ color: theme.faint, fontSize: 12 * theme.scale }}>{`${compactCount(plays)} ${plays === 1 ? 'play' : 'plays'}`}</Text>
    <TrackLikes row track={track} returnTo={returnTo} />
  </View>;
}

/** Likes or unlikes at once and toasts where the write settled; a tap before your likes have loaded shows too, and is saved once they have. */
export async function toggleLike(track: Track) {
  const before = likes.snapshot(track);
  // "retry like status" only reads it again; it never flips a like the label didn't offer
  if (!before.known && before.error) { toast.error('couldn’t load that like. retrying…'); await likes.load(track); return; }
  const outcome = await likes.toggle(track);
  if (!outcome) return;
  const key = `like:${track.record.uri}`;
  if (outcome.failed) toast.add('couldn’t update that like', 'error', 5000, undefined, key);
  else if (outcome.changed) toast.add(`${outcome.value ? 'liked' : 'unliked'} ${track.metadata.title}`, outcome.value ? 'success' : 'info', 3000, undefined, key);
}

export function LikeButton({ track, menu, small = false, row = false, onSlid }: { track: Track; menu?: boolean; /** a slide's release liked it: the menu it was in is done */ onSlid?: () => void; small?: boolean; row?: boolean }) {
  const state = useTrackLike(track);
  const theme = useAppearance();
  useEffect(() => { void likes.load(track); }, [track]);
  const heart = useRowHeart();
  const liked = state.known || state.liked ? state.liked : undefined;
  const retry = !state.known && !!state.error;
  const loading = !state.known && !state.error;
  return menu ? <ActionRow icon={Heart} label={retry ? 'retry like status' : liked ? 'unlike' : 'like'} onPress={() => void toggleLike(track)} onSlide={() => { void toggleLike(track); onSlid?.(); }} />
    : <Pressable accessibilityRole="button" accessibilityLabel={retry ? 'retry like status' : liked ? 'Unlike' : 'Like'}
      accessibilityState={{ selected: liked ?? false, busy: loading }}
      onPress={() => void toggleLike(track)} hitSlop={row ? rowSlop : undefined} style={[row ? [rowTarget, { width: heart }] : small ? smallTarget : target, { opacity: liked === undefined ? 0.5 : 1 }]}>
      <LikeHeart liked={liked} size={row ? heart : theme.grow(small ? 18 : 21)} />
    </Pressable>;
}

/** Who liked the track, from the shared like state, so a like you just made is already listed. */
export function People({ track, close }: { track: Track; close: () => void }) {
  const list = useLikers(track);
  const theme = useAppearance();
  useEffect(() => { void likes.loadLikers(track); }, [track]);
  return <>
    {list.people.map(actor => <Row key={actor.did} round
      image={actor.profile?.avatar_url} title={actor.profile?.display_name || actor.profile?.handle || actor.did}
      subtitle={actor.profile?.handle ? `@${actor.profile.handle}` : undefined}
      href={{ pathname: '/u/[handle]', params: { handle: actor.profile?.handle || actor.did } }} onNavigate={close} />)}
    {list.loading && <WaveLoading label="Loading likes" />}
    {list.error && !list.loading && <LoadFailed what="likes" retry={() => void likes.loadLikers(track)} />}
    {list.loaded && !list.loading && !list.error && !list.people.length && <Text style={{ color: theme.muted }}>no likes yet.</Text>}
    <LoadMore more={list.more} loading={list.loading} error={list.error} load={() => likes.loadLikers(track, { more: true })} />
  </>;
}

/** Where a number hung off a 44 pt icon button starts, so it clears the icon at any size. */
export const besideIcon = (icon: number) => Math.max(36, Math.round(22 + icon / 2 + 6));
/** How far that number grows with the phone's text size before it would run into the next icon. */
export const BESIDE_SCALE = 1.8;

const target = { minWidth: 44, height: 44, alignItems: 'center', justifyContent: 'center' } as const;
const countTarget = { flexDirection: 'row', minHeight: 44, minWidth: 28, gap: 6, alignItems: 'center', paddingRight: 8 } as const;
const rowTarget = { minHeight: 18, alignItems: 'center', justifyContent: 'center' } as const;
const countInRow = { minHeight: 18, minWidth: 24, paddingLeft: 4, justifyContent: 'center' } as const;
const rowSlop = { top: 6, bottom: 16, left: 14, right: 0 };
const countSlop = { top: 6, bottom: 16, left: 0, right: 16 };
const smallTarget = { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' } as const;
