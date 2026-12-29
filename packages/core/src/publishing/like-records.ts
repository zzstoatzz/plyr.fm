import type { AwaitStatus, Track } from '../api.ts';
import type { Did } from '../auth-state.ts';
import { createRecord, listRecords, ownedRkey, repoOk as ok, type RepoRpc } from './repo-rpc.ts';
import { publicTrackReference } from './track-reference.ts';

export interface LikeRef {
	uri: string;
	cid: string;
	rkey: string;
	subject: { uri: string; cid: string };
}

type ViewerLikes = { did: string; promise: Promise<Map<string, LikeRef>> };
const viewerLikes = new WeakMap<RepoRpc, ViewerLikes>();

/** your likes, kept as records on your own PDS */
export function likeRecords({ session, collection: name, settle }: {
	session(): { rpc: RepoRpc; did: Did };
	collection: string;
	/** waits for the appview to see a write */
	settle(uri: string, cid?: string): Promise<AwaitStatus>;
}) {
	const collection = name as `${string}.${string}.${string}`;

	/** every like record on the viewer's own PDS (authoritative), newest first */
	async function readLikes(): Promise<LikeRef[]> {
		const { rpc, did } = session();
		const out: LikeRef[] = [];
		let cursor: string | undefined;
		const seen = new Set<string>();
		do {
			const data = await ok(
				listRecords(rpc, {
					params: { repo: did, collection, limit: 100, cursor }
				})
			);
			for (const r of data.records) {
				const value = r.value as { subject?: { uri: string; cid: string } };
				if (!value.subject) continue;
				out.push({ uri: r.uri, cid: r.cid, rkey: ownedRkey(r.uri, did, collection), subject: value.subject });
			}
			cursor = data.cursor;
			if (cursor && seen.has(cursor)) throw new Error('your PDS repeated a likes page');
			if (cursor) seen.add(cursor);
		} while (cursor);
		return out;
	}

	/** which tracks the viewer likes, to show. one read per session, shared by every row; `like` and `unlike` read again. */
	function myLikes(): Promise<Map<string, LikeRef>> {
		const { rpc, did } = session();
		const cached = viewerLikes.get(rpc);
		if (cached?.did === did) return cached.promise;
		const promise = readLikes().then(likes => new Map(likes.map(like => [like.subject.uri, like])));
		const entry = { did, promise };
		viewerLikes.set(rpc, entry);
		void promise.catch(() => { if (viewerLikes.get(rpc) === entry) viewerLikes.delete(rpc); });
		return promise;
	}

	/**
	 * the viewer's like records for one track as their PDS has them now: another tab or device may have liked or unliked
	 * it since `myLikes` was read, and a track liked twice has two.
	 */
	async function likesOf(uri: string): Promise<LikeRef[]> {
		return (await readLikes()).filter(like => like.subject.uri === uri);
	}

	/** resolves 'indexed' without writing when the track was liked already */
	async function like(track: Track, { waitForIndex = true }: { waitForIndex?: boolean } = {}): Promise<AwaitStatus> {
		const { rpc, did } = session();
		const subject = publicTrackReference(track);
		const [shown, [existing]] = await Promise.all([myLikes(), likesOf(subject.uri)]);
		if (existing) {
			shown.set(subject.uri, existing);
			return settle(existing.uri, existing.cid);
		}
		const res = await ok(
			createRecord(rpc, {
				input: {
					repo: did,
					collection,
					record: { $type: collection, subject, createdAt: new Date().toISOString() }
				}
			})
		).catch((error: unknown) => { viewerLikes.delete(rpc); throw error; });
		shown.set(subject.uri, { uri: res.uri, cid: res.cid, rkey: ownedRkey(res.uri, did, collection), subject });
		const indexed = settle(res.uri, res.cid);
		return waitForIndex ? indexed : 'pending';
	}

	/** removes every like of the track, so one saved twice can't stay behind; 'absent' when there was none */
	async function unlike(track: Track, { waitForIndex = true }: { waitForIndex?: boolean } = {}): Promise<AwaitStatus> {
		const { rpc, did } = session();
		const [shown, copies] = await Promise.all([myLikes(), likesOf(track.record.uri)]);
		if (!copies.length) {
			shown.delete(track.record.uri);
			return 'absent';
		}
		for (const copy of copies) await ok(
			rpc.post('com.atproto.repo.deleteRecord', {
				input: { repo: did, collection, rkey: copy.rkey, swapRecord: copy.cid }
			})
		).catch((error: unknown) => { viewerLikes.delete(rpc); throw error; });
		shown.delete(track.record.uri);
		const indexed = Promise.all(copies.map(copy => settle(copy.uri)));
		return waitForIndex ? (await indexed).find(status => status !== 'deleted') ?? 'deleted' : 'pending';
	}

	return { myLikes, like, unlike };
}
