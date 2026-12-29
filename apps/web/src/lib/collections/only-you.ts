import { TID } from '@atproto/common-web';
import type { ListDetail } from '@plyr/next-core/api';
import { createOnlyYouPlaylists, createSpacePlaylists, resolveSubjects } from '@plyr/next-core/collections/space-playlists';
import { api } from '$lib/api';
import { auth } from '$lib/auth';
import { authConfig } from '$lib/auth-config';
import { privateLibrary, privateMusic } from '$lib/private-library';

type Account = ReturnType<typeof auth.getAuth>;

export const spacePlaylists = createSpacePlaylists(authConfig);

export function playlistSpace(account: Account) {
	return spacePlaylists.pds(account, auth.getAuth, () => TID.nextStr());
}

export const onlyYou = createOnlyYouPlaylists(did => {
	const account = auth.getAuth();
	if (account.did !== did || !account.playlistSpaces) return Promise.resolve([]);
	return playlistSpace(account).list();
});

// a sign-out or switch never leaves one account's only-you playlists drawn for the next
let signedIn = auth.getAuth().rpc;
auth.subscribe(() => {
	if (auth.getAuth().rpc === signedIn) return;
	signedIn = auth.getAuth().rpc;
	onlyYou.clear();
});

/** an only-you playlist with its tracks, or undefined when it's gone */
export async function onlyYouDetail(account: Account, rkey: string): Promise<ListDetail | undefined> {
	const owner = account.did;
	if (!owner) return;
	const found = await playlistSpace(account).read(rkey);
	if (!found) return;
	const music = privateMusic(account);
	const prefix = `${privateLibrary.privateSpace(owner)}/${owner}/${authConfig.NSID.track}/`;
	return spacePlaylists.detail(owner, found, subjects => resolveSubjects(subjects, {
		tracks: uris => api.resolveTracks(uris).then(page => page.data),
		privateTrack: uri => uri.startsWith(prefix) ? music.track(uri.slice(prefix.length)) : Promise.resolve(undefined),
		own: { listed: `at://${owner}/${authConfig.NSID.track}/`, hidden: prefix },
	}));
}
