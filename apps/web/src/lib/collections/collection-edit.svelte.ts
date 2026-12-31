import { tick } from 'svelte';
import { goto } from '$app/navigation';
import { trackIdFromUri, type AwaitStatus, type ListDetail, type Track } from '@plyr/next-core/api';
import type { AlbumEntry } from '@plyr/next-core/collections/album-membership';
import { carryEntries, draftChanged, placeKeys, playlistItems } from '@plyr/next-core/collections/collection-draft';
import { CollectionOrderConflict, CollectionOrderUnconfirmed, type CollectionRevision } from '@plyr/next-core/collections/collection-order';
import { moveItem } from '@plyr/next-core/behaviors/reorder';
import { sayFailure } from '@plyr/next-core/plain-error';
import { api } from '$lib/api';
import { auth } from '$lib/auth';
import { createPds } from '$lib/pds';
import { toast } from '$lib/toast.svelte';
import { onlyYou, onlyYouDetail, playlistSpace } from './only-you';

type Account = ReturnType<typeof auth.getAuth>;
type Saved = (now?: { revision: CollectionRevision; status: AwaitStatus; tracks: Track[] }) => void | Promise<void>;
export type CollectionEdit = ReturnType<typeof editCollection>;

/** A playlist or album being edited on its own page: a draft of its name, cover and tracks until it is saved. */
export function editCollection({ account, list, hidden, saved }: {
	account: Account; list: ListDetail;
	/** only the owner can see it: read and written in their own space */
	hidden: boolean;
	saved: Saved;
}) {
	const noun = list.object;
	const pds = createPds(account);
	const ordering = hidden ? undefined : pds.collectionOrder(noun);
	const space = hidden ? playlistSpace(account) : undefined;
	let live = true;
	const current = () => live && auth.getAuth().rpc === account.rpc;

	// what is saved: the page's own list to begin with, then the record itself once it's read
	let held = $state.raw(list.members.map(member => member.subject.uri));
	let savedName = $state(list.metadata.name ?? '');
	let revision = $state.raw<CollectionRevision>();
	// found by address, not version: a playlist goes on naming the version of a track it was made with
	let known = $state.raw(new Map(list.members.flatMap(member => member.track ? [[member.subject.uri, member.track] as const] : [])));

	let name = $state(savedName);
	let entries = $state.raw<AlbumEntry[]>(held.map((_, index) => index));
	let cover = $state<File>();
	let coverPending = $state(false);
	let ready = $state(false);
	let busy = $state<'saving' | 'deleting'>();
	let confirming = $state(false);
	let gone = $state(false);
	/** why the draft can't be saved as it is: it never loaded, or it changed elsewhere */
	let problem = $state('');

	const uriOf = (entry: AlbumEntry) => typeof entry === 'number' ? held[entry] : entry.record.uri;
	const keys = $derived(placeKeys(held));
	const rows = $derived(entries.map(entry => typeof entry === 'number'
		? { key: keys[entry], track: known.get(held[entry]) ?? null } : { key: `${entry.record.uri}#0`, track: entry }));
	const changed = $derived(draftChanged({ name, entries, cover: !!cover }, { name: savedName, count: held.length }));
	// the rows move from the start; only saving and deleting wait for the record
	const locked = $derived(!!busy || !!problem || confirming);

	async function load() {
		problem = '';
		ready = false;
		try {
			let uris: string[], title: string;
			if (space) {
				const found = await space.read(list.record.rkey);
				if (!found) throw new CollectionOrderConflict('this playlist is gone.');
				uris = found.value.items.map(item => item.subject.uri);
				title = found.value.name;
			} else {
				revision = await ordering!.read(list.record.uri);
				uris = revision.value.items.map(item => item.subject.uri);
				title = typeof revision.value.name === 'string' ? revision.value.name : '';
			}
			if (!current()) return;
			const missing = [...new Set(uris.filter(uri => !known.has(uri)))];
			if (missing.length) {
				const found = new Map(known);
				if (space) {
					const now = await onlyYouDetail(account, list.record.rkey).catch(() => undefined);
					for (const member of now?.members ?? []) if (member.track) found.set(member.subject.uri, member.track);
				} else for (let at = 0; at < missing.length; at += 100) {
					const page = await api.resolveTracks(missing.slice(at, at + 100).map(trackIdFromUri)).catch(() => undefined);
					for (const track of page?.data ?? []) found.set(track.record.uri, track);
				}
				if (!current()) return;
				known = found;
			}
			// a name typed while this was on its way stays
			if (name === savedName) name = title;
			savedName = title;
			// what was moved, taken out or added while it was on its way stays that way. the same list is left alone:
			// a new one would drop a row that's being dragged right now
			if (uris.length !== held.length || uris.some((uri, index) => uri !== held[index])) {
				entries = carryEntries(held, uris, entries);
				held = uris;
			}
			ready = true;
		} catch (failure) {
			if (current()) problem = sayFailure(failure, `could not open this ${noun}.`);
		}
	}
	void load();

	async function save() {
		if (!ready || locked || coverPending || !changed || !name.trim() || !current()) return;
		busy = 'saving';
		try {
			if (space) {
				await space.edit(list.record.rkey, { name, held, entries });
				if (!current()) return;
				if (account.did) void onlyYou.open(account.did, true);
				await saved();
				return;
			}
			const base = revision!;
			const result = noun === 'album' ? await pds.albumOrganization().save(base, entries, name.trim(), cover)
				: await ordering!.write(base, playlistItems(base.value.items, entries), name.trim());
			if (!current()) return;
			await saved({ ...result, tracks: rows.flatMap(row => row.track ? [row.track] : []) });
		} catch (failure) {
			if (auth.getAuth().rpc !== account.rpc) return;
			const said = sayFailure(failure, `could not save this ${noun}. try again.`);
			if (live && (failure instanceof CollectionOrderConflict || failure instanceof CollectionOrderUnconfirmed)) problem = said;
			else toast.error(said);
		} finally { busy = undefined; }
	}

	async function remove() {
		if (!ready || busy || !confirming || !current()) return;
		busy = 'deleting';
		try {
			if (space) {
				await space.delete(list.record.rkey);
				if (account.did) onlyYou.drop(account.did, list.id);
				gone = true;
			} else {
				const status = await pds.deleteCollection(list.record.uri, noun, revision!.cid);
				if (!current()) return;
				gone = true;
				if (status !== 'deleted' && status !== 'absent') { toast.add(`${noun} deleted. it leaves plyr.fm in a moment.`, 'success'); }
			}
			await tick();
			if (current()) await goto('/library', { replaceState: true });
		} catch (failure) {
			if (!current()) return;
			confirming = false;
			const said = sayFailure(failure, `could not delete this ${noun}. try again.`);
			if (failure instanceof CollectionOrderConflict) problem = said;
			else toast.error(said);
		} finally { busy = undefined; }
	}

	return {
		get name() { return name; }, set name(value: string) { name = value.replace(/\s*\n\s*/g, ' '); },
		get cover() { return cover; }, set cover(value: File | undefined) { cover = value; },
		get coverPending() { return coverPending; }, set coverPending(value: boolean) { coverPending = value; },
		get confirming() { return confirming; }, set confirming(value: boolean) { confirming = value; },
		get rows() { return rows; },
		get changed() { return changed; },
		get locked() { return locked; },
		get busy() { return busy; },
		get gone() { return gone; },
		get problem() { return problem; },
		get full() { return entries.length >= 500; },
		get ready() { return ready; },
		get canSave() { return ready && changed && !locked && !coverPending && !!name.trim(); },
		/** every track in it, by address */
		get uris() { return new Set(entries.map(uriOf)); },
		move: (from: number, to: number) => { if (!locked) entries = moveItem(entries, from, to); },
		remove: (index: number) => { if (!locked) entries = entries.filter((_, at) => at !== index); },
		add(track: Track) {
			if (locked || entries.length >= 500 || entries.some(entry => uriOf(entry) === track.record.uri)) return;
			// one taken out a moment ago comes back as it was
			const before = held.indexOf(track.record.uri);
			entries = [...entries, before >= 0 ? before : track];
		},
		/** starts over from what is saved now, dropping the draft */
		restart() { cover = undefined; name = savedName; entries = held.map((_, index) => index); confirming = false; void load(); },
		save, delete: remove,
		stop() { live = false; }
	};
}
