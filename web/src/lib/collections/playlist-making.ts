import { createSubscriber } from 'svelte/reactivity';
import { playlistIdFromUri, type ListDetail } from '@plyr/next-core/api';
import { createPlaylistMaker, type PlaylistMaker, type PlaylistWriter } from '@plyr/next-core/collections/playlist-maker';
import { createPlaylistPicks, startingPicks, type People } from '@plyr/next-core/collections/playlist-picks';
import { readFollows } from '@plyr/next-core/home-network';
import { createKeyedCache } from '@plyr/next-core/keyed-cache';
import { sayFailure } from '@plyr/next-core/plain-error';
import { api } from '$lib/api';
import { auth } from '$lib/auth';
import { newFromFollows } from '$lib/listening/following';
import { reads } from '$lib/session-reads';
import { toast } from '$lib/toast.svelte';
import { onlyYou, onlyYouDetail, playlistSpace, spacePlaylists } from './only-you';

type Account = ReturnType<typeof auth.getAuth>;

/** A core store's latest view, tracked by whatever reads it. */
export function live<V>(store: { snapshot: () => V; subscribe: (listener: () => void) => () => void }) {
	const track = createSubscriber(store.subscribe);
	return { get current() { track(); return store.snapshot(); } };
}

const rkeyOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);

function publicWriter(account: Account): PlaylistWriter {
	const open = () => import('$lib/pds').then(({ createPds }) => createPds(account));
	return {
		async create(name, first) {
			const pds = await open();
			const { uri } = await pds.createPlaylist(name, first);
			void pds.pendingCreates('playlist').then(operations => {
				const accepted = operations.find(operation => operation.uri === uri && operation.cid);
				return accepted && pds.dismissCreate(accepted);
			}).catch(() => {});
			return { uri, id: playlistIdFromUri(uri) };
		},
		add: async (uri, tracks) => (await open()).addToPlaylist(uri, ...tracks),
		rename: async (uri, name) => (await open()).renameCollection(uri, name, 'playlist')
	};
}

function onlyYouWriter(account: Account): PlaylistWriter {
	const pds = playlistSpace(account);
	const reread = () => { if (account.did) void onlyYou.open(account.did, true); };
	return {
		async create(name, first) {
			const list = await pds.create(name, first);
			if (account.did) onlyYou.put(account.did, list);
			return { uri: list.record.uri, id: list.id };
		},
		add: (uri, tracks) => pds.add(rkeyOf(uri), ...tracks).then(reread),
		rename: (uri, name) => pds.rename(rkeyOf(uri), name).then(reread)
	};
}

// One of each for the session, so the atlas and the playlist's own page add to the same one,
// and a look at another playlist doesn't lose a name typed for a new one.
let draft: PlaylistMaker | undefined;
let filling: PlaylistMaker | undefined;
let signedIn = auth.getAuth().rpc;
auth.subscribe(() => {
	if (auth.getAuth().rpc === signedIn) return;
	signedIn = auth.getAuth().rpc;
	draft = filling = undefined;
});

function start(from?: Parameters<typeof createPlaylistMaker>[0]['start']) {
	const account = auth.getAuth();
	return createPlaylistMaker({
		writer: hidden => hidden ? onlyYouWriter(account) : publicWriter(account),
		failed: (failure, doing) => {
			if (auth.getAuth().rpc === account.rpc) toast.error(sayFailure(failure, doing === 'add' ? 'could not add that track. try again.' : 'could not save the name. try again.'));
		},
		start: from
	});
}

const open = (key: 'uri' | 'id', value: string) => [draft, filling].find(maker => maker?.snapshot().made?.[key] === value);

/** The new playlist, picked up where it was left until its first track is saved. */
export const newPlaylist = (): PlaylistMaker => draft && !draft.snapshot().made ? draft : draft = start();

export function addingTo(list: ListDetail, hidden: boolean): PlaylistMaker {
	const { uri } = list.record;
	return open('uri', uri) ?? (filling = start({ name: list.metadata.name ?? '', onlyYou: hidden, made: { uri, id: list.id } }));
}

/** The playlist an atlas link names, if it is this account's to add to. */
export async function playlistFor(id: string): Promise<PlaylistMaker | undefined> {
	if (id === 'new') return newPlaylist();
	const known = open('id', id);
	if (known) return known;
	const account = auth.getAuth();
	const address = spacePlaylists.parseId(id);
	if (address && address.owner !== account.did) return;
	const list = address ? await onlyYouDetail(account, address.rkey) : await api.playlist(id);
	if (list && list.owner.did === account.did && auth.getAuth().rpc === account.rpc) return addingTo(list, !!address);
}

/** An edit changed the list, so what was added before it no longer says what's in it. */
export function doneAdding(uri: string) {
	if (draft?.snapshot().made?.uri === uri) draft = undefined;
	if (filling?.snapshot().made?.uri === uri) filling = undefined;
}

const people = createKeyedCache((did): Promise<People> =>
	readFollows(did, new AbortController().signal).then(follows => new Map(follows.map(follow => [follow.did, follow]))), { max: 2, freshFor: 600_000 });

export function playlistPicks(did: string) {
	return createPlaylistPicks({
		viewer: did,
		people: () => people.load(did),
		suggest: (query, signal) => api.playlistSuggestions({ ...query, limit: 14 }, signal).then(found => found.data),
		async start() {
			const [likes, followed, popular] = await Promise.all([
				api.actorLikes(did, { limit: 30 }).then(page => page.data, () => []),
				newFromFollows(did).then(found => found.tracks, () => []),
				reads.chart.load('month:24').then(entries => entries.map(entry => entry.track), () => [])
			]);
			return startingPicks(likes, followed, popular);
		}
	});
}
