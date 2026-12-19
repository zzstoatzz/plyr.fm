import { PlainError } from '@plyr/next-core/plain-error';
import { P256Keypair } from '@atproto/crypto';
import { getRandomBytesAsync, randomUUID } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import type { Auth } from './auth-state';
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

export async function gatedAudioUrl(uri: string, auth: Auth): Promise<string> {
	const startedAt = Date.now();
	const source = await resolveGatedAudio(uri, auth, transport);
	const headers = await source.headers();
	const key = `${source.url}#${randomUUID()}`;
	sources.set(key, { uri: source.url, headers: { ...headers, [PROGRESSIVE]: source.mimeType } });
	console.info('[playback] gated source', { resolveMs: Date.now() - startedAt, bytes: source.size });
	return key;
}

export function gatedAudioSource(key: string): { uri: string; headers: Record<string, string> } {
	const source = sources.get(key);
	if (!source) throw new PlainError('this track has no audio');
	return source;
}

export function releaseGatedAudioUrl(key: string) {
	sources.delete(key);
}
