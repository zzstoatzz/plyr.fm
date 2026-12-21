import { PlainError } from '@plyr/next-core/plain-error';
import { P256Keypair } from '@atproto/crypto';
import { isCid, isLexMap, type LexMap } from '@atproto/lex-data';
import { lexParse } from '@atproto/lex-json';
import { createSpaceSigHeaders, encapsulate, formatMacRequest, parseSpaceToken, RECORD_MAC_PROFILE, verifyRecord } from '@atproto/space';
import { isSpaceAtUriString } from '@atproto/syntax';
import { createGatedAudio, isSpaceCredentialRequest, type GatedAudioSource } from '@plyr/next-core/gated-audio';
import { auth } from '$lib/auth';
import type { PrivateArtwork } from '@plyr/next-core/publishing/private-music';
import { MAX_ARTWORK_BYTES } from '@plyr/next-core/publishing/artwork-model';
import { preparePrivateAudio, privateAudioUrl, readAheadPrivateAudio, releasePrivateAudio } from './private-audio';

export const { resolveGatedAudio, warmGatedAudio, openSpaceBlob } = createGatedAudio<P256Keypair, LexMap>({
	isSpaceAtUriString, createSpaceSigHeaders, encapsulate, formatMacRequest, parseSpaceToken,
	RECORD_MAC_PROFILE, verifyRecord, isCid, isLexMap, lexParse
});

export interface AudioSource {
	url: string;
	/** Drives the element itself, for sources a plain `src` cannot play (HLS through hls.js). */
	attach?(audio: HTMLAudioElement): void;
	release?(): void;
}

/** Resolves a gated track before its press (and starts the streaming worker); true when this account may play it. */
export function warmProtectedAudio(uri: string): Promise<boolean> {
	const account = auth.getAuth();
	if (!account.agent) return Promise.resolve(false);
	void preparePrivateAudio().catch(() => undefined);
	return warmGatedAudio(uri, account, { fetch: (url, init) => fetch(url, init), keypair: () => P256Keypair.create() });
}

/** Reads a gated track's audio ahead of its press (the track page, next in the queue) for an account that may play it. */
export async function readAheadProtectedAudio(uri: string): Promise<void> {
	const account = auth.getAuth();
	if (!account.agent) return;
	const source = await resolveGatedAudio(uri, account, { fetch: (url, init) => fetch(url, init), keypair: () => P256Keypair.create() });
	await readAheadPrivateAudio(source);
}

/** The account once its session has been restored, so a signed-in listener is never told to sign in while it loads. */
function restoredAccount(signal: AbortSignal): Promise<ReturnType<typeof auth.getAuth>> {
	const now = auth.getAuth();
	if (now.ready) return Promise.resolve(now);
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		const stop = auth.subscribe(() => {
			const next = auth.getAuth();
			if (!next.ready) return;
			finish();
			resolve(next);
		});
		const abort = () => { finish(); reject(signal.reason); };
		const finish = () => { stop(); signal.removeEventListener('abort', abort); };
		signal.addEventListener('abort', abort, { once: true });
	});
}

export async function protectedAudio(uri: string, signal: AbortSignal): Promise<AudioSource> {
	const account = await restoredAccount(signal);
	signal.throwIfAborted();
	const guard = () => {
		signal.throwIfAborted();
		if (auth.getAuth().agent !== account.agent) throw new PlainError('account changed. try again.');
	};
	const source = await resolveGatedAudio(uri, account, {
		guard,
		fetch: (url, init) => {
			// An in-flight credential can be shared by two tracks in the same Space.
			return isSpaceCredentialRequest(url)
				? fetch(url, init)
				: fetch(url, { ...init, signal, cache: 'no-store' });
		},
		keypair: () => P256Keypair.create()
	});
	const guarded = {
		...source,
		async headers() {
			guard();
			const headers = await source.headers();
			guard();
			return headers;
		}
	};
	let next: AudioSource;
	try {
		const url = await privateAudioUrl(guarded);
		next = { url, release: () => releasePrivateAudio(url) };
	} catch {
		guard();
		next = await bufferedAudio(guarded, signal);
	}
	try {
		guard();
		return next;
	} catch (error) {
		next.release?.();
		throw error;
	}
}

async function bufferedAudio(source: GatedAudioSource, signal: AbortSignal): Promise<AudioSource> {
	const response = await fetch(source.url, { headers: await source.headers(), redirect: 'error', cache: 'no-store', signal });
	if (!response.ok || !response.body) throw new PlainError('could not load this protected audio');
	const reader = response.body.getReader();
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let bytes = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > source.size) throw new Error('invalid protected audio length');
			chunks.push(value);
		}
		if (bytes !== source.size) throw new Error('incomplete protected audio');
		const url = URL.createObjectURL(new Blob(chunks, { type: source.mimeType }));
		return { url, release: () => URL.revokeObjectURL(url) };
	} finally { await reader.cancel().catch(() => undefined); }
}

/** A private track's cover, fetched with the owner's space credential and kept as an object URL. */
export async function privateCoverUrl(artwork: PrivateArtwork): Promise<string> {
	const account = auth.getAuth();
	const response = await openSpaceBlob(artwork, account, {
		guard: () => { if (auth.getAuth().agent !== account.agent) throw new PlainError('account changed. try again.'); },
		fetch: (url, init) => fetch(url, init),
		keypair: () => P256Keypair.create()
	});
	const bytes = await response.arrayBuffer();
	if (!bytes.byteLength || bytes.byteLength > MAX_ARTWORK_BYTES) throw new PlainError('could not load this cover');
	return URL.createObjectURL(new Blob([bytes], { type: artwork.mimeType }));
}
