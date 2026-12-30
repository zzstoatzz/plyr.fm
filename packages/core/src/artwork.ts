import type { ListSummary, Track } from './api.ts';
import { audioOrigin } from './downloads/manifest.ts';

export function trackArtwork(track: Track): string | undefined {
  return track.media.artwork?.url || track.artist.profile.avatar_url || undefined;
}

/** The track's own cover, never the artist's avatar standing in: what "no cover" on the you page means. */
export function trackCover(track: Track): string | undefined {
  return track.media.artwork?.url || undefined;
}

export function collectionArtwork(list: ListSummary): string | undefined {
  return list.media?.artwork?.url || list.owner.profile?.avatar_url || undefined;
}

/** A cover blob through next's copy (services/audio images.ts): sized, cached, and no PDS lookup first. */
export function coverUrl(did: string, cid: string): string {
  return `${audioOrigin}/images/${cid}?did=${did}`;
}

// Largest displayed edge, in points, still served from a list thumbnail.
export const THUMBNAIL_MAX_SIZE = 96;

const plyrImage = /^(https:\/\/images\.plyr\.fm\/images\/(?![A-Za-z0-9_-]*_thumb\.)[A-Za-z0-9_-]+)\.(?:jpe?g|png|webp|gif)$/i;
const bskyAvatar = /^(https:\/\/cdn\.bsky\.app\/img\/)avatar(\/plain\/.+)$/;
// next's cover copier (services/audio images.ts) serves sized WebP variants with `&w=`
const mirrored = /^https:\/\/(?:media\.plyr\.fm|plyr-next-audio\.n8-3e9\.workers\.dev)\/images\/b[a-z2-7]{58}\?did=[A-Za-z0-9:.-]+$/;

/**
 * A small rendition of artwork for list-sized covers. Uploaded artwork can be a
 * 24-megapixel phone photo; decoding dozens of those for 48pt rows exhausts iOS
 * Safari's memory and crashes the tab. plyr stores a 96px WebP beside every image
 * (`<id>_thumb.webp`, as production's `thumbnail_url`), and Bluesky serves avatar
 * thumbnails. Other URLs are returned unchanged.
 */
export function thumbnailUrl(uri: string): string {
  const image = plyrImage.exec(uri);
  if (image) return `${image[1]}_thumb.webp`;
  if (mirrored.test(uri)) return `${uri}&w=${THUMBNAIL_MAX_SIZE}`;
  const avatar = bskyAvatar.exec(uri);
  if (avatar) return `${avatar[1]}avatar_thumbnail${avatar[2]}`;
  return uri;
}

// production's, the first bucket's (files at its root) and staging's; images.plyr.fm serves the same files
const legacyBucket = /^https:\/\/pub-(?:7ea7ea9a6f224f4f8c0321a2bb008c5a|308b393655d9474fa790a0ff4200a3ca|148bea22ba8645d5b056ad9980e6f752)\.r2\.dev\//;
const resizable = /^(https:\/\/images(?:-stg)?\.plyr\.fm)(\/(?!cdn-cgi\/)[^?#]+)$/;
// Bluesky serves an avatar as a ~128px thumbnail or the ~1000px original, nothing between
const bskyAvatarBlob = /^https:\/\/cdn\.bsky\.app\/img\/avatar\/plain\/(did:[A-Za-z0-9:.-]+)\/(b[a-z2-7]{58})(?:@jpeg)?$/;
const widths = [192, 320, 640, 1280];
/** Every width a cover is asked for in. */
export const ARTWORK_WIDTHS = [THUMBNAIL_MAX_SIZE, ...widths];

/**
 * The URL to load for artwork drawn `size` points wide at `density` pixels per
 * point. Covers that fit in the stored thumbnail use it; larger plyr images are
 * resized at the CDN edge (as production's `resizedImageUrl`), next's copies
 * and Bluesky avatars load as one of next's sized copies, all in a few fixed
 * widths so the dock, the morph and now playing share cache entries. Legacy
 * `r2.dev` links are rate limited by Cloudflare, so they load from the same
 * bucket through `images.plyr.fm`.
 */
export function displayUrl(uri: string, size: number, density: number): string {
  const canonical = uri.replace(legacyBucket, 'https://images.plyr.fm/');
  const pixels = size * density;
  if (pixels <= THUMBNAIL_MAX_SIZE) {
    const thumbnail = thumbnailUrl(canonical);
    if (thumbnail !== canonical) return thumbnail;
  }
  const width = widths.find(candidate => candidate >= pixels) ?? widths[widths.length - 1];
  if (mirrored.test(canonical)) return `${canonical}&w=${width}`;
  const avatar = bskyAvatarBlob.exec(canonical);
  // `avatar=1`: a CID gone stale since the last identity refresh loads as the owner's current avatar
  if (avatar) return `${coverUrl(avatar[1], avatar[2])}&avatar=1&w=${width}`;
  const image = resizable.exec(canonical);
  if (!image) return canonical;
  return `${image[1]}/cdn-cgi/image/width=${width},quality=82,format=auto${image[2]}`;
}

/**
 * What to try, in order, for artwork drawn `size` points wide: the sized URL, then the
 * original, then for plyr's own uploads the 96px thumbnail: some old originals are gone from
 * the bucket while their thumbnail is still there. A Bluesky avatar tries next's sized copy (which stands in the owner's current
 * avatar for a stale CID) and Bluesky's thumbnail; a small one never falls back to the
 * ~1000px original, which costs ten times the bytes of the slot it fills.
 */
export function artworkSources(uri: string, size: number, density: number): string[] {
  const avatar = bskyAvatarBlob.exec(uri);
  if (!avatar) {
    const canonical = uri.replace(legacyBucket, 'https://images.plyr.fm/');
    return [...new Set([displayUrl(uri, size, density), canonical, ...(plyrImage.test(canonical) ? [thumbnailUrl(canonical)] : [])])];
  }
  const pixels = size * density;
  // next's copy comes in 96 too, for slots Bluesky's thumbnail would fill
  const copy = pixels <= THUMBNAIL_MAX_SIZE ? `${coverUrl(avatar[1], avatar[2])}&avatar=1&w=${THUMBNAIL_MAX_SIZE}` : displayUrl(uri, size, density);
  return [...new Set([displayUrl(uri, size, density), copy, ...(pixels <= 256 ? [thumbnailUrl(uri)] : [uri])])];
}

// WebKit aims for 512px now-playing artwork (MediaSessionArtworkSizing::idealSize).
export const NOW_PLAYING_ARTWORK_SIZE = 512;

/**
 * Artwork for the system's now playing (lock screen, control center), sized first: iOS leaves the tile
 * blank for a multi-megapixel original. Shaped as web `MediaImage`s; the sized copy carries `sizes` so
 * WebKit tries it first and the original is only a fallback.
 */
export function nowPlayingArtwork(uri: string | undefined): { src: string; sizes?: string }[] {
  if (!uri) return [];
  const [sized, ...rest] = artworkSources(uri, NOW_PLAYING_ARTWORK_SIZE, 1);
  const size = `${NOW_PLAYING_ARTWORK_SIZE}x${NOW_PLAYING_ARTWORK_SIZE}`;
  return rest.length ? [{ src: sized, sizes: size }, ...rest.map(src => ({ src }))] : [{ src: sized }];
}
