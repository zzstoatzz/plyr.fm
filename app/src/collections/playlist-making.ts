import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ListDetail, Track } from '@plyr/next-core/api';
import { createPlaylistMaking, withAdded } from '@plyr/next-core/collections/playlist-making';
import type { PlaylistMaker } from '@plyr/next-core/collections/playlist-maker';
import { followingLatest } from '@plyr/next-core/following-latest';
import { createKeyedCache } from '@plyr/next-core/keyed-cache';
import { api } from '../api-client';
import { getAuth, subscribeAuth } from '../auth-state';
import { createPds } from '../pds';
import { toast } from '../toast';
import { onlyYou, onlyYouDetail, playlistSpace, spacePlaylists } from './only-you';

const followed = createKeyedCache(did => followingLatest(did, api, new AbortController().signal).then(found => found.tracks), { max: 2, freshFor: 300_000 });

const making = createPlaylistMaking({
  getAuth, subscribeAuth, api, onlyYou, onlyYouDetail,
  pds: createPds,
  space: playlistSpace,
  parseId: spacePlaylists.parseId,
  sayError: toast.error,
  followed: followed.load,
  popular: () => api.chart('month', 24).then(page => page.data.map(entry => entry.track)),
});
export const { newPlaylist, playlistFor, playlistPicks } = making;

const nothing = { subscribe: () => () => {}, snapshot: () => undefined };
/** What is in a playlist being made or added to, as it changes. */
export function usePlaylistMaker(maker: PlaylistMaker): ReturnType<PlaylistMaker['snapshot']>;
export function usePlaylistMaker(maker: PlaylistMaker | undefined): ReturnType<PlaylistMaker['snapshot']> | undefined;
export function usePlaylistMaker(maker: PlaylistMaker | undefined) {
  const store = maker ?? nothing;
  return useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
}

/** An owner's playlist that can be added to: what they add here or on the atlas shows at once, and stays until the catalog has it too. */
export function useAdding(known: ListDetail | undefined, { mine, onlyYouList = false, reread }: { mine: boolean; onlyYouList?: boolean; reread: () => void }) {
  const [edits, setEdits] = useState(0);
  const uri = known?.record.uri;
  const { rpc } = getAuth();
  // one for as long as this playlist is open; a reread of the same list keeps it
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const maker = useMemo(() => known && mine && known.object === 'playlist' ? making.addingTo(known, onlyYouList) : undefined, [uri, mine, onlyYouList, rpc, edits]);
  const view = usePlaylistMaker(maker);
  const list = useMemo(() => known && withAdded(known, view?.tracks ?? []), [known, view?.tracks]);
  const saving = !!view?.saving;
  const waiting = !!view && !saving && list !== known;
  const asked = useRef<readonly Track[]>(undefined);
  useEffect(() => {
    // once per change: a catalog that is slow to catch up isn't asked over and over
    if (!waiting || asked.current === view?.tracks) return;
    asked.current = view?.tracks;
    reread();
  }, [waiting, view?.tracks, reread]);
  const edited = useCallback(() => { if (uri) making.doneAdding(uri); setEdits(value => value + 1); }, [uri]);
  return { list, maker, saving, edited };
}
