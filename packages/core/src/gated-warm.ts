import type { Playback, Track } from './api.ts';
import { isPrivateTrack } from './track-access.ts';

// a gated track resolved before it is pressed (on screen, opened, next in the queue), so the press only fetches audio

export interface GatedWarmPorts {
	signedIn(): boolean;
	playback(id: string): Promise<Playback>;
	/** resolves the space record ahead of a press; true when this account may play it */
	warm(record: string): Promise<boolean>;
}

/** whether a track's audio sits in a space, so a press runs the gated chain */
export function isGatedTrack(track: Track): boolean {
	return isPrivateTrack(track) || !!track.access.space_uri;
}

/** how long an answer stands: as long as the resolved source is kept; asking again re-reads that */
const fresh_ms = 60_000;

export function createGatedWarmer(ports: GatedWarmPorts, limit = 2) {
	const known = new Map<string, { answer: Promise<boolean>; until: number }>();
	const waiting: (() => void)[] = [];
	let running = 0;

	async function slot<T>(work: () => Promise<T>): Promise<T> {
		if (running >= limit) await new Promise<void>(resolve => waiting.push(resolve));
		running += 1;
		try { return await work(); } finally {
			running -= 1;
			waiting.shift()?.();
		}
	}

	const records = new Map<string, Promise<string | undefined>>();
	/** the space record a gated track's audio is read from (looked up once per track) */
	function record(track: Track): Promise<string | undefined> {
		if (isPrivateTrack(track)) return Promise.resolve(track.record.uri);
		let kept = records.get(track.id);
		if (!kept) {
			kept = ports.playback(track.id).then(({ availability }) => availability.status === 'gated' ? availability.space?.record ?? undefined : undefined);
			kept.catch(() => records.delete(track.id));
			records.set(track.id, kept);
		}
		return kept;
	}

	/**
	 * Resolves a gated track ahead of a press. Answers whether this account can play it (from the artist's PDS
	 * granting a credential, the same answer a press gets), or null for a track that isn't gated or no account.
	 */
	function warm(track: Track): Promise<boolean | null> {
		if (!isGatedTrack(track) || !ports.signedIn()) return Promise.resolve(null);
		const kept = known.get(track.id);
		if (kept && Date.now() < kept.until) return kept.answer;
		const answer = slot(async () => {
			const address = await record(track);
			return address ? ports.warm(address) : false;
		}).catch(() => false);
		const entry = { answer, until: Infinity };
		known.set(track.id, entry);
		void answer.then(() => { entry.until = Date.now() + fresh_ms; });
		return answer;
	}

	function forget() { known.clear(); }

	return { warm, record, forget };
}
