import { PlainError } from '@plyr/next-core/plain-error';
import { P256Keypair } from '@atproto/crypto';
import { getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import { clearPreloadedSource, preload } from 'expo-audio';
import type { Auth } from './auth-state';
import { recordPlayback, urlHost } from '@plyr/next-core/playback-diagnostics';
import { resolveGatedAudio, warmGatedAudio, type SpaceAudioTransport } from './gated-audio-shared';

/** The header the patched expo-audio reads to play a source while it downloads (ProgressiveLoader.swift). */
const PROGRESSIVE = 'X-Plyr-Progressive';
const sources = new Map<string, { uri: string; headers: Record<string, string> }>();

/**
 * A key for a purchased or otherwise gated track, played with `gatedAudioSource`. A PDS serves a
 * space blob without range support, which AVPlayer refuses to stream, so the patched player
 * downloads it once and plays from the bytes as they arrive instead of after the last one.
 */
const transport: SpaceAudioTransport = {
	fetch: (url, init) => fetch(url, init),
	keypair: async () => P256Keypair.import(await getRandomBytesAsync(32))
};

/** Resolves a gated track before its press; true when this account may play it. */
export function warmGatedTrack(uri: string, auth: Auth): Promise<boolean> {
	return warmGatedAudio(uri, auth, transport);
}

const preloaded: string[] = [];
const handedOver = new Set<string>();

/**
 * Starts a gated track's download before its press (track page, next in the queue). expo-audio keeps the item by
 * URL and hands it to the player when the same source is played, so the press finds its bytes already arriving.
 * At most two are held, like the web player.
 */
export async function preloadGatedTrack(uri: string, auth: Auth): Promise<void> {
	const source = await resolveGatedAudio(uri, auth, transport);
	const headers = await source.headers();
	await preload({ uri: source.url, headers: { ...headers, [PROGRESSIVE]: source.mimeType } });
	const at = preloaded.indexOf(source.url);
	if (at >= 0) preloaded.splice(at, 1);
	preloaded.push(source.url);
	while (preloaded.length > 2) void clearPreloadedSource({ uri: preloaded.shift()! });
}

export async function gatedAudioUrl(uri: string, auth: Auth): Promise<string> {
	const startedAt = Date.now();
	const source = await resolveGatedAudio(uri, auth, transport);
	const headers = await source.headers();
	const key = `${source.url}#${randomUUID()}`;
	// the player takes a preloaded item for this url; a press that fails on it is retried once with a fresh download
	const at = preloaded.indexOf(source.url);
	if (at >= 0) { preloaded.splice(at, 1); handedOver.add(key); }
	sources.set(key, { uri: source.url, headers: { ...headers, [PROGRESSIVE]: source.mimeType } });
	const step = { resolveMs: Date.now() - startedAt, bytes: source.size, mime: source.mimeType, preloaded: at >= 0 };
	console.info('[playback] gated source', step);
	recordPlayback('gated source', step);
	return key;
}

export function gatedAudioSource(key: string): { uri: string; headers: Record<string, string> } {
	const source = sources.get(key);
	if (!source) throw new PlainError('this track has no audio');
	return source;
}

/**
 * AVPlayer says "The operation could not be completed" whether the artist's host refused the download or the file won't
 * decode. This asks the host for the same audio once more and records what it answered (status, error name, size, the
 * file's first bytes) for the failure report; it gives up after 5 seconds.
 */
export async function recordGatedAnswer(key: string): Promise<void> {
	const source = sources.get(key);
	if (!source) return;
	const { [PROGRESSIVE]: mime, ...headers } = source.headers;
	const stop = new AbortController(), startedAt = Date.now();
	const timer = setTimeout(() => stop.abort(), 5_000);
	try {
		const response = await fetch(source.uri, { headers, signal: stop.signal });
		const answer = { mime, status: response.status, type: response.headers.get('content-type'), length: response.headers.get('content-length'),
			encoding: response.headers.get('content-encoding'), host: urlHost(response.url), elapsedMs: Date.now() - startedAt };
		if (!response.ok) {
			const failure: { error?: unknown } | null = await response.json().catch(() => null);
			recordPlayback('gated answer', { ...answer, error: String(failure?.error ?? 'unnamed').slice(0, 60) });
			return;
		}
		const first = (await response.body?.getReader().read())?.value;
		recordPlayback('gated answer', { ...answer, head: first && [...first.slice(0, 48)].map(byte => byte.toString(16).padStart(2, '0')).join('') });
	} catch (cause) {
		recordPlayback('gated answer', { error: cause instanceof Error ? cause.name : 'unknown', elapsedMs: Date.now() - startedAt });
	} finally {
		clearTimeout(timer);
		stop.abort();
	}
}

/** true once for a source the player took from a preload, so a press that failed on it can try a fresh download */
export function tookPreload(key: string): boolean {
	return handedOver.delete(key);
}

export function releaseGatedAudioUrl(key: string) {
	sources.delete(key);
	handedOver.delete(key);
}
