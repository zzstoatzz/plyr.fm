import { useEffect, useSyncExternalStore } from 'react';
import { TID } from '@atproto/common-web';
import type { ListDetail } from '@plyr/next-core/api';
import { createOnlyYouPlaylists, createSpacePlaylists, resolveSubjects } from '@plyr/next-core/collections/space-playlists';
import { api } from '../api-client';
import * as config from '../auth-config';
import { getAuth, subscribeAuth, type Auth } from '../auth-state';
import { privateLibrary } from '../publishing/private-config';
import { privatePds } from '../publishing/private-pds';

export const spacePlaylists = createSpacePlaylists(config);

export function playlistSpace(auth: Auth) {
  return spacePlaylists.pds(auth, getAuth, () => TID.nextStr());
}

// kept in memory only: never written to the device, dropped on a sign-out or switch
export const onlyYou = createOnlyYouPlaylists(did => {
  const auth = getAuth();
  if (auth.did !== did || !auth.playlistSpaces) return Promise.resolve([]);
  return playlistSpace(auth).list();
});
let signedIn = getAuth().rpc;
subscribeAuth(() => {
  if (getAuth().rpc === signedIn) return;
  signedIn = getAuth().rpc;
  onlyYou.clear();
});

/** an only-you playlist with its tracks, or undefined when it's gone */
export async function onlyYouDetail(auth: Auth, rkey: string): Promise<ListDetail | undefined> {
  const owner = auth.did;
  if (!owner) return;
  const found = await playlistSpace(auth).read(rkey);
  if (!found) return;
  const music = privatePds(auth);
  const prefix = `${privateLibrary.privateSpace(owner)}/${owner}/${config.NSID.track}/`;
  return spacePlaylists.detail(owner, found, subjects => resolveSubjects(subjects, {
    tracks: uris => api.resolveTracks(uris).then(page => page.data),
    privateTrack: uri => uri.startsWith(prefix) ? music.track(uri.slice(prefix.length)) : Promise.resolve(undefined),
    own: { listed: `at://${owner}/${config.NSID.track}/`, hidden: prefix },
  }));
}

/** the signed-in account's only-you playlists, read once it can keep them */
export function useOnlyYou(auth: Auth) {
  const did = auth.did;
  const allowed = auth.playlistSpaces;
  const view = useSyncExternalStore(onlyYou.subscribe, () => onlyYou.snapshot(did, allowed), () => onlyYou.snapshot(did, allowed));
  useEffect(() => { if (did && auth.playlistSpaces) void onlyYou.open(did); }, [did, auth.playlistSpaces]);
  return view;
}
