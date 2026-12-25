import { PlainError } from '@plyr/next-core/plain-error';
import { P256Keypair } from '@atproto/crypto';
import { getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { fetch } from 'expo/fetch';
import { Platform } from 'react-native';
import { clearPreloadedSource, preload } from 'expo-audio';
import { AUDIO_CONTAINERS, containerFromContentType } from '@plyr/next-core/audio-format';
import type { Auth } from './auth-state';
import { writeAudio } from './audio-to-file';
import { recordPlayback, urlHost } from '@plyr/next-core/playback-diagnostics';
import { resolveGatedAudio, warmGatedAudio, type SpaceAudioTransport } from './gated-audio-shared';

/** The header the patched expo-audio reads to play a source while it downloads (ProgressiveLoader.swift). */
const PROGRESSIVE = 'X-Plyr-Progressive';
const sources = new Map<string, { uri: string; headers: Record<string, string> }>();
/** track records iOS refused to play while they download: they play from a temporary file until the app closes */
const refused = new Set<string>();
const recordOf = new Map<string, string>();
const files = new Map<string, File>();
const folder = new Directory(Paths.cache, 'gated-audio');
try { if (folder.exists) folder.delete(); } catch { /* left from a run that ended mid-track; the next launch tries again */ }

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
	if (refused.has(uri)) return;
	const source = await resolveGatedAudio(uri, auth, transport);
	const headers = await source.headers();
	await preload({ uri: source.url, headers: { ...headers, [PROGRESSIVE]: source.mimeType } });
	const at = preloaded.indexOf(source.url);
	if (at >= 0) preloaded.splice(at, 1);
	preloaded.push(source.url);
	while (preloaded.length > 2) void clearPreloadedSource({ uri: preloaded.shift()! });
}

/** `arriving` runs as a whole-file download moves; throwing from it stops the download. */
export async function gatedAudioUrl(uri: string, auth: Auth, arriving: () => void = () => {}): Promise<string> {
	const startedAt = Date.now();
	const source = await resolveGatedAudio(uri, auth, transport);
	const headers = await source.headers();
	const key = `${source.url}#${randomUUID()}`;
	if (refused.has(uri)) {
		// a download that fails too was the connection or the host, not the player
		const file = await wholeFile(source.url, headers, source.mimeType, source.size, arriving).catch(error => { refused.delete(uri); throw error; });
		files.set(key, file);
		sources.set(key, { uri: file.uri, headers: {} });
		recordPlayback('gated source', { resolveMs: Date.now() - startedAt, bytes: source.size, mime: source.mimeType, file: true });
		return key;
	}
	recordOf.set(key, uri);
	// the player takes a preloaded item for this url; a press that fails on it is retried once with a fresh download
	const at = preloaded.indexOf(source.url);
	if (at >= 0) { preloaded.splice(at, 1); handedOver.add(key); }
	sources.set(key, { uri: source.url, headers: { ...headers, [PROGRESSIVE]: source.mimeType } });
	const step = { resolveMs: Date.now() - startedAt, bytes: source.size, mime: source.mimeType, preloaded: at >= 0 };
	console.info('[playback] gated source', step);
	recordPlayback('gated source', step);
	return key;
}

/** The whole track in a file only this app can read, deleted when the player lets go of it. */
async function wholeFile(url: string, headers: Record<string, string>, mime: string, size: number, arriving: () => void): Promise<File> {
	const stop = new AbortController();
	const response = await fetch(url, { headers, signal: stop.signal });
	folder.create({ idempotent: true, intermediates: true });
	// AVPlayer tells a local file's format from its name
	const container = containerFromContentType(mime);
	const file = new File(folder, `${randomUUID()}.${container ? AUDIO_CONTAINERS[container].fileType : 'mp3'}`);
	try {
		await writeAudio(response, size, () => { file.create(); return file.open(FileMode.WriteOnly); }, arriving);
		return file;
	} catch (error) {
		stop.abort();
		if (file.exists) file.delete();
		throw error;
	}
}

/**
 * Says iOS refused to play this source while it downloads. True when loading its track again plays it from a temporary
 * file instead, which AVPlayer opens where it won't take the same bytes as they arrive (a bought WAV on iOS 27.4).
 */
export function refusedWhileDownloading(key: string): boolean {
	const uri = recordOf.get(key);
	if (!uri || Platform.OS !== 'ios') return false;
	refused.add(uri);
	return true;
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
	if (!source || files.has(key)) return;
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
	recordOf.delete(key);
	const file = files.get(key);
	files.delete(key);
	if (file?.exists) file.delete();
}
