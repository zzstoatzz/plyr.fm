import { RepoResponseError, repoOk as ok, getRecord, putRecord, type RepoRpc } from './repo-rpc.ts';
import type { Did } from '../auth-state';
import { trackIdFromUri, type AwaitStatus, type createApi } from '../api.ts';
import { isOpen } from '../access/policy.ts';
import type { MediaFile } from './private-music';
import { editedRecord, TrackRevisionConflict, type TrackEdits, type TrackRevision } from './track-edits.ts';
import { sameRecord } from './create-operation.ts';
import { pointedTrackAudio, replacedTrackAudio, TrackWriteUnconfirmed } from './track-audio.ts';
import { PlainError } from '../plain-error.ts';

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
	async function editTrack(uri: string, edits: TrackEdits, revision?: TrackRevision): Promise<AwaitStatus> {
		assertSession();
		const { rpc, did } = session();
		const rkey = ownedRkey(uri, did, trackCollection);
		const current = revision ?? await readTrack(uri, rkey);
		if (current.uri !== uri) throw new Error('track revision does not match');
		assertSession();
		const record = editedRecord(current.value, edits);
		if (edits.artwork) Object.assign(record, await uploadArtwork(edits.artwork));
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
