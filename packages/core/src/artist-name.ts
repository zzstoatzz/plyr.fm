import type { Track } from './api.ts';

/** The name an account goes by, or undefined when it has none: the api then answers with its handle or DID. */
export function accountName({ did, handle, display_name }: { did: string; handle: string; display_name: string }): string | undefined {
  const name = display_name.trim();
  return name && name.toLowerCase() !== handle.toLowerCase() && name !== did ? name : undefined;
}

/**
 * Who a track is by, everywhere it's drawn or sent: the account's name today. The name saved on the record is a
 * copy from upload day, so it only stands in when the account has none. Never the account's DID.
 */
export function artistName({ artist: { did, profile }, metadata }: Pick<Track, 'artist' | 'metadata'>): string {
  return accountName({ did, ...profile }) ?? (metadata.artist_name?.trim() || profile.handle || 'unknown artist');
}
