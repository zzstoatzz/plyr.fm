import { useEffect } from 'react';
import * as Haptics from 'expo-haptics';
import type { Track } from '@plyr/next-core/api';
import { listenBlock } from '@plyr/next-core/listen-blocked';
import { playRefusal, refusalWays } from '@plyr/next-core/access/play-refusal';
import type { WayIn } from '@plyr/next-core/access/ways-in';
import { getAuth } from './auth-state';
import { listPolicies } from './access/policy-pds';
import { trackSpace } from './access/policy';
import { artistName } from './CatalogPieces';
import { buyLinksAllowed } from './selling/storefront';
import { sellers } from './track-extras';
import { trackAlbums } from './use-album-id';
import { toast } from './toast';

const KEY = 'play-refusal';
// outside the US App Store a toast never points at paying somewhere else
const PAID = new Set<WayIn['kind']>(['buy', 'support', 'supporter', 'purchase', 'receipt']);

function show(error: string, track: Track, found?: WayIn[]) {
  const ways = found && (buyLinksAllowed() ? found : found.filter(way => !PAID.has(way.kind)));
  const refusal = playRefusal(error, artistName(track), ways);
  const action = refusal.action;
  toast.add(refusal.message, refusal.type, action ? 6000 : undefined,
    !action ? undefined
      : action.kind === 'buy' ? { label: action.label, url: action.url }
      : action.kind === 'sign-in' ? { label: action.label, href: { pathname: '/login', params: { return_to: `/track/${track.id}` } } }
      : { label: action.label, href: `/track/${track.id}` },
    KEY);
}

/**
 * Every failed play says why in one toast, with the one thing to do about it, and a buzz where the press was: rows and
 * the player bar keep their own words. Now playing (`open`) already shows every reason; the track's own screen
 * (`onPage`) shows only the ways into a closed track, so any other reason is still said there.
 */
export function usePlayRefusalToast(error: string | null | undefined, track: Track | undefined, { open, onPage }: { open: boolean; onPage: boolean }) {
  useEffect(() => {
    if (!error || !track) return;
    // the audio element's own errors aren't written for people
    const said = listenBlock(error) ? error : 'couldn’t play this track';
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    if (open) return;
    const block = listenBlock(said);
    if (block !== 'no-access' && block !== 'sign-in') { show(said, track); return; }
    if (onPage) return;
    // one toast, with the buy already in it: wait briefly for the artist's rules, then point at all the ways in
    let live = true;
    const late = new Promise<undefined>(done => setTimeout(done, 1200));
    const ways = refusalWays(track, {
      space: trackSpace(track),
      artist: did => sellers.load(did),
      album: item => trackAlbums.load(item),
      policies: (author, space) => listPolicies(author, space),
      viewer: getAuth().did ?? undefined,
      artistName: artistName(track)
    });
    void Promise.race([ways, late]).then(found => { if (live) show(said, track, found); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per failure, not per render of the same track
  }, [error, track?.id]);
}
