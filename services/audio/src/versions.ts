import { signedClaim } from "./upload-capability.ts";

// An earlier version of a track, for its artist. Its public address is closed (served.ts), so this is another door to
// the same bytes: the coordinator lists a track's versions for the account that owns it (services/api/src/internal/
// uploads/versions.zig) and signs an address for each, good for a few hours. Holding the address is the permission, so
// a player can use it as it is; it is never a public address, and opening it says nothing about whether the file is served.
//
//   GET/HEAD /v1/versions/{claim}   the audio that plays, Range-capable; ?original the file as the artist sent it

const FILE = /^(?:audio\/b[a-z2-7]{58}|media\/[a-f0-9]{64}\/[0-9a-f-]{36}|old\/[0-9a-zA-Z_-]{1,64}\.[0-9a-z]{2,5})$/;
const LONGEST = 7 * 60 * 60 * 1000;

/** The file a signed address opens; null when it isn't one, or not any more. */
export async function versionAt(token: string, secret: string | undefined, now = Date.now()): Promise<string | null> {
  const claim = await signedClaim(token, secret);
  if (claim === null || typeof claim !== "object") return null;
  const { version, purpose, file, expiresAt } = claim as Record<string, unknown>;
  return version === 2 && purpose === "track-version" && typeof file === "string" && FILE.test(file)
    && typeof expiresAt === "number" && Number.isSafeInteger(expiresAt) && expiresAt > now && expiresAt <= now + LONGEST ? file : null;
}

type Held = Pick<R2Bucket, "head">;
/** Where the artist's own bytes of a file are; the first plyr.fm's are in its bucket. */
const placeOf = (file: string, audio: Held, old: Held): [Held, string] =>
  file.startsWith("old/") ? [old, `audio/${file.slice("old/".length)}`] : [audio, file.replace(/^media\//, "uploads/")];

/** GET /v1/served/{file}: how big it is as the artist sent it, what it is and when it came. */
export async function measure(file: string, audio: Held, old: Held): Promise<Response> {
  if (!FILE.test(file)) return new Response("not audio", { status: 400 });
  const [bucket, key] = placeOf(file, audio, old);
  const object = await bucket.head(key);
  if (!object) return new Response("not here", { status: 404 });
  return Response.json({ sizeBytes: object.size, contentType: object.httpMetadata?.contentType, storedAt: object.uploaded.getTime() });
}

/** Audio of the first plyr.fm, straight from its bucket. */
export async function readOld(request: Request, file: string, old: Pick<R2Bucket, "head" | "get">): Promise<Response> {
  const key = `audio/${file.slice("old/".length)}`;
  const ranged = request.headers.has("range");
  let object: R2Object | R2ObjectBody | null;
  try { object = request.method === "HEAD" ? await old.head(key) : await old.get(key, ranged ? { range: request.headers } : {}); }
  catch { return new Response(null, { status: 416 }); }
  if (!object) return new Response(null, { status: 404 });
  const headers = new Headers({ "accept-ranges": "bytes", etag: object.httpEtag });
  object.writeHttpMetadata(headers);
  let length = object.size, status = 200;
  if (ranged && request.method !== "HEAD" && object.range) {
    const range = object.range as { offset?: number; length?: number; suffix?: number };
    const start = range.suffix !== undefined ? Math.max(0, object.size - range.suffix) : range.offset ?? 0;
    length = range.suffix !== undefined ? object.size - start : Math.min(range.length ?? object.size, object.size - start);
    headers.set("content-range", `bytes ${start}-${start + length - 1}/${object.size}`);
    status = 206;
  }
  headers.set("content-length", String(length));
  return new Response("body" in object ? (object as R2ObjectBody).body : null, { status, headers });
}

/** The answer for a signed address: nobody keeps a copy of it. */
export function privately(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "private, no-store");
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-expose-headers", "accept-ranges, content-length, content-range");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  headers.delete("vary");
  return new Response(response.body, { status: response.status, headers });
}
