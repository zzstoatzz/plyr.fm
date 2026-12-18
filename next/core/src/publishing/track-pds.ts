import { RepoResponseError, repoOk as ok, getRecord, putRecord, uploadRepoBlob, type RepoRpc } from './repo-rpc.ts';
import type { Did } from '../auth-state';
import { trackIdFromUri, type AwaitStatus, type createApi } from '../api.ts';
import { isOpen } from '../access/policy.ts';
import type { MediaFile } from './private-music';
import type { DownloadPolicy } from '../pds';
import { normalizeTrackTags } from './track-tags.ts';
import { sameRecord } from './create-operation.ts';
import { pointedTrackAudio, replacedTrackAudio, TrackWriteUnconfirmed } from './track-audio.ts';
import { PlainError } from '../plain-error.ts';
import { withTrackSelfLabels } from '../content-labels.ts';

export class TrackRevisionConflict extends PlainError {
  constructor() { super('this track changed elsewhere. reload the latest version before saving.'); }
}

export interface TrackEdits {
	tags?: string[];
	title: string;
	album: string;
	description: string;
	/** a new cover (File), remove it (null), or keep it (undefined) */
	artwork?: MediaFile | null;
	/** in home, latest and top tracks; undefined leaves it as it is */
	listed?: boolean;
	downloads?: DownloadPolicy;
	/** the explicit and sexual self-labels; undefined leaves each as it is */
	explicit?: boolean;
	sexual?: boolean;
}

export function trackEditor({ session, assertSession, ownedRkey, uploadArtwork, settle, trackCollection, readPublicTrack }: {
  session: () => { rpc: RepoRpc; did: Did };
  assertSession: () => void;
  trackCollection: `${string}.${string}.${string}`;
  readPublicTrack: ReturnType<typeof createApi>['track'];
  ownedRkey: (uri: string, did: string, collection: string) => string;
  uploadArtwork: (file: MediaFile) => Promise<{ imageBlob: unknown; imageUrl: string }>;
  settle: (uri: string, cid?: string) => Promise<AwaitStatus>;
}) {
  async function requireOpenAudio(uri: string) {
    assertSession();
    const track = await readPublicTrack(trackIdFromUri(uri), { fresh: true });
    assertSession();
    if (track.record.uri !== uri || track.artist.did !== session().did || !isOpen(track)) {
      throw new PlainError('replace protected or restricted audio in the current app.');
    }
  }
	async function editTrack(uri: string, edits: TrackEdits, revision?: Awaited<ReturnType<typeof myTrack>>): Promise<AwaitStatus> {
		assertSession();
		const { rpc, did } = session();
		const rkey = ownedRkey(uri, did, trackCollection);
		const tags = edits.tags === undefined ? undefined : normalizeTrackTags(edits.tags);
		const current = revision ?? await readTrack(uri, rkey);
		if (current.uri !== uri) throw new Error('track revision does not match');
		assertSession();
		let record = { ...(current.value as Record<string, unknown>) };
		if (tags !== undefined) record.tags = tags;
		if (!edits.title.trim()) throw new PlainError('a track needs a title');
		record.title = edits.title.trim();
		for (const key of ['album', 'description'] as const) {
			const v = edits[key].trim();
			if (v) record[key] = v;
			else delete record[key];
		}
		if (edits.listed === true) delete record.visibility;
		else if (edits.listed === false) record.visibility = 'unlisted';
		if (edits.downloads) record.downloadPolicy = edits.downloads;
		record = withTrackSelfLabels(record, { explicit: edits.explicit, sexual: edits.sexual });
		if (edits.artwork === null) {
			delete record.imageBlob;
			delete record.imageUrl;
		} else if (edits.artwork) {
			Object.assign(record, await uploadArtwork(edits.artwork));
		}
		assertSession();
		const res = await ok(
			putRecord(rpc, {
				input: {
					repo: did,
					collection: trackCollection,
					rkey,
					record,
					swapRecord: current.cid
				}
			})
		).then(result => {
			assertSession();
			if (result.uri !== uri || !result.cid) throw new TrackWriteUnconfirmed();
			return result;
		}).catch(async (error: unknown) => {
			assertSession();
			if (error instanceof RepoResponseError && error.error === 'InvalidSwap') throw new TrackRevisionConflict();
			throw error;
		});
		return await settle(res.uri, res.cid);
	}

	/**
	 * New audio for a published track. Only the audio fields change, each try against the latest revision, so an
	 * edit to its details made meanwhile is kept rather than refused. `audio` is a blob already on the PDS, or a
	 * copy in plyr.fm storage with the original's blob beside it.
	 */
	async function replaceTrackAudio(uri: string, audio: { blob: unknown; file: MediaFile; duration?: number; fileType?: string } | { audioUrl: string; original?: unknown; fileType: string; duration?: number }): Promise<AwaitStatus> {
		assertSession();
		const { rpc, did } = session();
		const rkey = ownedRkey(uri, did, trackCollection);
		await requireOpenAudio(uri);
		for (let attempt = 0; ; attempt++) {
			const current = await readTrack(uri, rkey);
			const before = current.value as Record<string, unknown>;
			const record = 'blob' in audio ? replacedTrackAudio(before, audio.file, audio.blob, audio.duration, audio.fileType) : pointedTrackAudio(before, audio);
			try {
				const result = await ok(putRecord(rpc, { input: { repo: did, collection: trackCollection, rkey, record, swapRecord: current.cid } }));
				assertSession();
				if (result.uri !== uri || !result.cid) throw new TrackWriteUnconfirmed();
				return await settle(uri, result.cid);
			} catch (error) {
				assertSession();
				if (!(error instanceof RepoResponseError && error.error === 'InvalidSwap') || attempt >= 2) {
					// a lost reply can hide a write that landed
					const latest = await readTrack(uri, rkey).catch(() => undefined);
					if (latest && sameRecord(latest.value, record)) return await settle(uri, latest.cid);
					throw error instanceof RepoResponseError && error.error === 'InvalidSwap' ? new TrackRevisionConflict() : error;
				}
			}
		}
	}

	async function readTrack(uri: string, rkey: string) {
		assertSession();
		const { rpc, did } = session();
		const result = await ok(
			getRecord(rpc, { params: { repo: did, collection: trackCollection, rkey } })
		);
		assertSession();
		if (result.uri !== uri || !result.cid) throw new PlainError('could not read your track revision');
		return { ...result, cid: result.cid };
	}

	async function myTrack(uri: string) {
		const { did } = session();
		return readTrack(uri, ownedRkey(uri, did, trackCollection));
	}

	async function deleteTrack(uri: string): Promise<AwaitStatus> {
		const { rpc, did } = session();
		const rkey = ownedRkey(uri, did, trackCollection);
		const { cid } = await readTrack(uri, rkey);
		assertSession();
		await ok(
			rpc.post('com.atproto.repo.deleteRecord', {
				input: { repo: did, collection: trackCollection, rkey, swapRecord: cid }
			})
		);
		return await settle(uri);
	}
  return { myTrack, editTrack, replaceTrackAudio, deleteTrack };
}
