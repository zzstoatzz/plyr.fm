/**
 * Cover art for next.plyr.fm, copied off the artist's PDS on first request.
 *
 *   GET/HEAD /images/{cid}?did={owner}[&avatar=1][&w=96|192|320|640|1280]
 *
 * A PDS serves the full-size original (often a 12-megapixel phone photo) and can drop a blob nothing references any
 * more, so the API points covers here instead. On a miss the worker fetches the blob from the owner's PDS, keeps it
 * only if the bytes hash to the CID, and stores the picture alone in R2 for good, whichever app uploaded it; sized WebP
 * variants are made from that once and stored beside it. The CID fixes the bytes, so anyone may trigger the copy: the
 * most it can store is an image some repo published.
 *
 * An avatar CID goes stale when its owner changes their avatar between identity refreshes, and the PDS drops the old
 * blob. With `avatar=1` such a miss answers with the owner's current avatar (`pictureOf`, same verified copy), sized, and
 * cached only briefly, so a stale avatar still loads at the size it's drawn.
 */

import { pictureOnly } from "../../../packages/core/src/publishing/image-metadata.ts";
import { pds } from "./genres.ts";

export interface ImageEnv {
  IMAGES: R2Bucket;
  IMAGES_API?: ImagesBinding;
}
type Fetch = typeof fetch;

/** track lexicon `imageBlob.maxSize` */
export const MAX_BYTES = 10_000_000;
const MAX_REDIRECTS = 3;
export const WIDTHS = [96, 192, 320, 640, 1280] as const;
const PATH = /^\/images\/(b[a-z2-7]{58})$/;
const DID = /^did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9.-]+)$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
// the current avatar standing in for a stale CID: until the next identity refresh points pages at it directly
const STAND_IN = "public, max-age=3600";
// a picture only someone's profile names: they can change it, and nothing tells the cache
const PICTURE = "public, max-age=86400";
const PROFILE = { collection: "app.bsky.actor.profile", rkey: "self" };
const DAY = 86_400_000;
// timing-allow-origin: pages can read image sizes and timings from resource timing
const CORS = { "access-control-allow-origin": "*", "timing-allow-origin": "*" };

/** Why an image may be shown: something on plyr.fm names it, it is only someone's picture, or it was one before. */
export type Standing = "named" | "picture" | "replaced";

export async function routeImages(request: Request, env: ImageEnv, get: Fetch = fetch, standing: Standing = "named"): Promise<Response | null> {
  const url = new URL(request.url);
  const match = PATH.exec(url.pathname);
  if (!match) return null;
  if (request.method !== "GET" && request.method !== "HEAD")
    return text(405, "method not allowed", { allow: "GET, HEAD" });
  const cid = match[1];
  const widthParam = url.searchParams.get("w");
  const width = widthParam === null ? null : WIDTHS.find(value => String(value) === widthParam);
  if (width === undefined) return text(400, `w must be one of ${WIDTHS.join(", ")}`);
  const did = url.searchParams.get("did");
  if (did !== null && !DID.test(did)) return text(400, "did is not a plc or web DID");

  if (standing !== "replaced") {
    const keep = standing === "picture" ? PICTURE : IMMUTABLE;
    // a stored variant answers without touching the original, which can be megabytes
    if (width !== null) {
      const variant = await env.IMAGES.get(`images/${cid}/w${width}`);
      if (variant) return respond(request, cid, variant.body, variant.size, variant.httpMetadata?.contentType ?? "image/webp", keep);
    }
    if (width === null) {
      const object = await env.IMAGES.get(`images/${cid}`);
      if (object?.httpMetadata?.contentType) return respond(request, cid, object.body, object.size, object.httpMetadata.contentType, keep);
    }

    const original = await stored(env, cid, did, get);
    if (original) return await serve(request, env, cid, original, width, keep, cid);
  }
  if (!did || url.searchParams.get("avatar") !== "1") return text(404, "not found");

  const current = await pictureOf(env.IMAGES, did, cid, get);
  if (!current || current === cid) return text(404, "not found");
  const tag = `${cid},${current}`;
  if (width !== null) {
    const variant = await env.IMAGES.get(`images/${current}/w${width}`);
    if (variant) return respond(request, tag, variant.body, variant.size, variant.httpMetadata?.contentType ?? "image/webp", STAND_IN);
  }
  const replacement = await stored(env, current, did, get);
  if (!replacement) return text(404, "not found");
  return await serve(request, env, current, replacement, width, STAND_IN, tag);
}

/** `original` (stored under `cid`) at `width`, making and keeping the variant on first ask. */
async function serve(request: Request, env: ImageEnv, cid: string, original: Original, width: number | null, cacheControl: string, tag: string): Promise<Response> {
  if (width === null) return respond(request, tag, original.bytes, original.bytes.byteLength, original.contentType, cacheControl);
  const made = await resize(env, original.bytes, width);
  // the original stands in for a variant Cloudflare Images couldn't make this time: not for keeps
  if (!made) return respond(request, tag, original.bytes, original.bytes.byteLength, original.contentType, "no-store");
  await env.IMAGES.put(`images/${cid}/w${width}`, made, { httpMetadata: { contentType: "image/webp", cacheControl: IMMUTABLE } });
  return respond(request, tag, made, made.byteLength, "image/webp", cacheControl);
}

/**
 * The CID of `did`'s picture now, null when they have none. No plyr.fm record names one, their Bluesky profile does, so
 * this reads it from their own server, which must also have the picture: naming a file isn't enough to open our copy.
 *
 * The answer is kept for a day, so a page of faces doesn't ask a server for each one, and a server that is down doesn't
 * take its people's faces with it.
 */
export async function pictureOf(bucket: Pick<R2Bucket, "head" | "put">, did: string, asked: string, get: Fetch = fetch, now = Date.now()): Promise<string | null> {
  if (!DID.test(did)) return null;
  const key = `pictures/${did}`;
  const kept = (await bucket.head(key))?.customMetadata;
  const before = kept?.cid || null;
  // a different one asked for may be the one they just changed to
  if (kept && now - Number(kept.at) < (before === asked ? DAY : 5 * 60_000)) return before;
  const cid = await namedPicture(did, get);
  if (cid === undefined || (cid && cid !== before && !await verifiedBlob(did, cid, get))) return before;
  await bucket.put(key, "", { customMetadata: { cid: cid ?? "", at: String(now) } });
  return cid;
}

/** What the profile on their own server names; undefined when it couldn't be read. */
async function namedPicture(did: string, get: Fetch): Promise<string | null | undefined> {
  try {
    const host = await pds(did, get);
    const response = await get(`${host}/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({ repo: did, ...PROFILE })}`, { redirect: "manual" });
    if (response.status === 400 && (await response.json() as { error?: unknown }).error === "RecordNotFound") return null;
    if (!response.ok) return undefined;
    const record = await response.json() as { value?: { avatar?: { ref?: { $link?: unknown } } } };
    const link = record.value?.avatar?.ref?.$link;
    return typeof link === "string" && /^b[a-z2-7]{58}$/.test(link) ? link : null;
  } catch {
    return undefined;
  }
}

type Original = { bytes: ArrayBuffer; contentType: string };

/** The verified original, from R2 or else copied from the owner's PDS. */
async function stored(env: ImageEnv, cid: string, did: string | null, get: Fetch): Promise<Original | null> {
  const key = `images/${cid}`;
  const object = await env.IMAGES.get(key);
  if (object) {
    const bytes = await object.arrayBuffer();
    return { bytes, contentType: object.httpMetadata?.contentType ?? sniff(new Uint8Array(bytes)) ?? "application/octet-stream" };
  }
  if (!did) return null;
  const blob = await verifiedBlob(did, cid, get);
  if (!blob) return null;
  const contentType = sniff(new Uint8Array(blob));
  if (!contentType) return null;
  // a file too damaged to take apart is served as it is: a browser may still draw it
  const bytes = pictureOnly(new Uint8Array(blob))?.slice().buffer ?? blob;
  await env.IMAGES.put(key, bytes, { httpMetadata: { contentType, cacheControl: IMMUTABLE } });
  return { bytes, contentType };
}

/** The file `cid` as `did`'s own server gives it, or null when it doesn't have those bytes. */
async function verifiedBlob(did: string, cid: string, get: Fetch): Promise<ArrayBuffer | null> {
  const digest = cidDigestHex(cid);
  const blob = digest ? await fetchBlob(did, cid, get) : null;
  return blob && hex(await crypto.subtle.digest("SHA-256", blob)) === digest ? blob : null;
}

async function fetchBlob(did: string, cid: string, get: Fetch): Promise<ArrayBuffer | null> {
  let host: string;
  try {
    host = await pds(did, get);
  } catch {
    return null;
  }
  const response = await followBlob(`${host}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid })}`, get);
  if (!response?.ok) return null;
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
  const bytes = await response.arrayBuffer();
  return bytes.byteLength > 0 && bytes.byteLength <= MAX_BYTES ? bytes : null;
}

/**
 * A PDS may answer getBlob with a redirect to its blob store: Bluesky's hosts send a 307 to a presigned R2 URL.
 * Followed over https only, a few hops at most; the bytes are checked against the CID either way.
 */
export async function followBlob(url: string, get: Fetch): Promise<Response | null> {
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await get(url, { redirect: "manual" });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    void response.body?.cancel();
    if (!location) return null;
    const next = new URL(location, url);
    if (next.protocol !== "https:") return null;
    url = next.href;
  }
  return null;
}

/** A WebP `width` pixels wide, or null when Cloudflare Images can't make one (the original is served instead). */
export async function resize(env: ImageEnv, bytes: ArrayBuffer, width: number): Promise<ArrayBuffer | null> {
  if (!env.IMAGES_API) return null;
  try {
    const stream = new Response(bytes).body!;
    const result = await env.IMAGES_API.input(stream)
      .transform({ width, fit: "scale-down" })
      .output({ format: "image/webp", quality: 82 });
    return await result.response().arrayBuffer();
  } catch (error) {
    console.warn(`image resize failed: ${(error as Error)?.message ?? error}`);
    return null;
  }
}

/** The accepted cover types, by their bytes: a PDS may report any content type. */
export function sniff(bytes: Uint8Array): string | null {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

/** "b" + base32(0x01 0x55 0x12 0x20 || digest) -> hex digest, or null */
export function cidDigestHex(cid: string): string | null {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of cid.slice(1)) {
    if (!alphabet.includes(char)) return null;
    buffer = (buffer << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  if (bytes.length !== 36) return null;
  if (bytes[0] !== 0x01 || bytes[1] !== 0x55 || bytes[2] !== 0x12 || bytes[3] !== 0x20) return null;
  return hex(new Uint8Array(bytes.slice(4)));
}

function hex(value: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(value)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Tagged with the CID(s) so a removed cover can be purged from the edge cache (`ctx.cache.purge`). */
function respond(request: Request, cid: string, body: ArrayBuffer | ReadableStream, size: number, contentType: string, cacheControl = IMMUTABLE): Response {
  const headers = { ...CORS, "content-type": contentType, "content-length": String(size), "cache-control": cacheControl, "cache-tag": cid };
  if (request.method === "HEAD" && body instanceof ReadableStream) void body.cancel();
  return new Response(request.method === "HEAD" ? null : body, { headers });
}

/** Errors are never cached: a cover missing now can be copied on the next try. */
function text(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...CORS, "cache-control": "no-store", ...extra } });
}
