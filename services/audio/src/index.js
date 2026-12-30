import { routeUpload } from "./upload-worker.ts";
import { routeLegacyGated } from "./legacy-gated.ts";
import { routeGenres } from "./genres.ts";
import { WorkerEntrypoint } from "cloudflare:workers";
import { routeImages, cidDigestHex, pictureOf } from "./images.ts";
import { routeAppIcons } from "./app-icons.ts";
import { verifyCapability } from "./upload-capability.ts";
import { SNIFF_BYTES, sniffAudioType } from "./audio-sniff.ts";
import { decidedFile, decide, fileAt, isServed, oldFile, remove, ruleOf, said, settled, noteRefusal } from "./served.ts";
import { measure, privately, readOld, versionAt } from "./versions.ts";
import { requestedSpan, streamStart } from "./stream-start.ts";
export { OwnerUploads } from "./upload-worker.ts";

// Content-addressed audio for next.plyr.fm (cover art: images.ts, other apps' icons: app-icons.ts).
//
//   GET/HEAD /audio/{cid}  public, Range-capable, immutable
//            ?stream       the same from its first audio frame, for players (stream-start.ts)
//            404 while no public track may play it (served.ts, which also answers for audio.plyr.fm and images.plyr.fm)
//   GET/HEAD /v1/versions/{claim}  audio a track had before, for its artist (versions.ts)
//   PUT      /audio/{cid}  bearer UPLOAD_TOKEN (the backend mirror) or an upload
//                          capability (the uploading client); body must hash to the cid
//
// The key's CID (v1, raw codec, sha2-256) fixes the digest, and R2 rejects the
// write unless the streamed bytes match it, so even a leaked token can only
// store bytes that some record already names.
//
// The served content type is what the bytes are (audio-sniff.ts), not what the
// uploader claimed: objects written since record the sniff in customMetadata, and
// older ones are sniffed on read and rewritten once with the corrected type.

const MAX_BYTES = 104_857_600; // track lexicon audioBlob.maxSize
const SNIFFED = "sniffed"; // customMetadata key: the sniffed type, or "unknown"
const KEY = /^audio\/(b[a-z2-7]{58})$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers":
    "accept-ranges, content-length, content-range, etag",
};

// Props are part of the cache key and cached images never expire: when stored ones change, change this
// and every address is read from R2 again. Turning the rule on does that too: nothing answered without it stays.
const images = (ctx, env) => ctx.exports.Images({ props: { copies: "picture only", ...ruleOf(env) === "on" && { rule: "on" } } });

// Cover art and app icons go through this entrypoint so Workers caching (wrangler.toml) answers
// repeat requests at the edge without running the worker or reading R2.
export class Images extends WorkerEntrypoint {
  async fetch(request) {
    // only asked when the cache has no answer; `forget` empties it when a cover stops being served
    const file = fileAt(new URL(request.url).pathname);
    const standing = file ? await standingOf(request, this.env, file) : "named";
    if (!standing) return text(404, "not found", { "cache-control": "no-store" });
    return await routeImages(request, this.env, fetch, standing) ?? await routeAppIcons(request, this.env, this.ctx) ?? text(404, "not found");
  }

  /** Empties the cache of a cover at every size. A purge only reaches the entrypoint it's called from. */
  async forget(cid) {
    if (!await this.purge(cid)) return false;
    // a read that began before the cover was closed can still be written to the cache after the first purge
    this.ctx.waitUntil(scheduler.wait(10_000).then(() => this.purge(cid)));
    return true;
  }

  async purge(cid) {
    const { success, errors } = await this.ctx.cache.purge({ tags: [cid] });
    if (!success) console.warn(`could not purge ${cid}: ${JSON.stringify(errors)}`);
    return success;
  }
}

/** Why an image may be shown (images.ts), or null when it may not. */
async function standingOf(request, env, file) {
  const rule = ruleOf(env);
  const asked = new URL(request.url).searchParams;
  if (rule !== "on" || asked.get("avatar") !== "1" || !asked.get("did")) return await isServed(env.AUDIO, file, rule) ? "named" : null;
  if (await said(env.AUDIO, file) === "yes") return "named";
  // most pictures never get a yes, so they're looked up before waiting for one
  const cid = file.slice("images/".length);
  if (await pictureOf(env.IMAGES, asked.get("did"), cid) === cid) return "picture";
  return await isServed(env.AUDIO, file, rule) ? "named" : "replaced";
}

/** Logs a played file that the rule refuses, or would. */
async function noteAudio(env, host, file) {
  if (await settled(env.AUDIO, file) === null) noteRefusal(ruleOf(env), host, file);
}

/** Logs an image that the rule refuses, or would. One asked for as someone's picture never is: theirs now takes its place. */
async function noteImage(request, env, host) {
  const url = new URL(request.url);
  const file = fileAt(url.pathname);
  if (!file || await settled(env.AUDIO, file) === "yes") return;
  if (url.searchParams.get("avatar") === "1" && url.searchParams.get("did")
    && await pictureOf(env.IMAGES, url.searchParams.get("did"), file.slice("images/".length))) return;
  noteRefusal(ruleOf(env), host, url.searchParams.get("avatar") === "1" ? `${file} avatar` : file);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname, host } = new URL(request.url);
    const rule = ruleOf(env);
    if (host === "audio.plyr.fm" || host === "images.plyr.fm") return oldFile(env.AUDIO, request, rule, ctx);
    if (/^\/(images|apps)\//.test(pathname)) {
      const response = await images(ctx, env).fetch(request);
      if (rule === "on" ? response.status === 404 : rule === "log" && response.ok) ctx.waitUntil(noteImage(request, env, host).catch(error => console.warn(`could not ask about ${pathname}: ${error}`)));
      return response;
    }
    const decided = decidedFile(pathname);
    if (decided) {
      if (!["GET", "PUT", "DELETE"].includes(request.method)) return text(405, "method not allowed", { allow: "GET, PUT, DELETE" });
      if (!env.UPLOAD_TOKEN || !(await authorized(request, env.UPLOAD_TOKEN))) return text(401, "unauthorized");
      if (request.method === "GET") return measure(decided, env.AUDIO, env.OLD_AUDIO);
      if (request.method === "DELETE") return remove(env.AUDIO, env.IMAGES, decided, new URL(request.url).searchParams.get("turn"));
      const answer = await decide(env.AUDIO, decided, request);
      if (!decided.startsWith("images/") || !answer.ok || await answer.clone().text() !== "no") return answer;
      // not done until the cached copies are gone: the ingester asks again
      return await images(ctx, env).forget(decided.slice("images/".length)) ? answer : text(503, "still cached");
    }
    if (pathname.startsWith("/v1/versions/")) return version(request, env, ctx);
    const file = request.method === "GET" || request.method === "HEAD" ? fileAt(pathname) : null;
    if (!file) return route(request, env, ctx);
    // asked side by side, so a play waits for one read of the bucket, not two
    const [response, answer] = await Promise.all([route(request, env, ctx), (rule === "on" ? settled : said)(env.AUDIO, file)]);
    if (rule !== "off" && answer === null && response.status < 400) ctx.waitUntil(noteAudio(env, host, file).catch(error => console.warn(`could not ask about ${file}: ${error}`)));
    if (rule === "on" ? answer === "yes" : answer !== "no") return response;
    void response.body?.cancel();
    return text(404, "not found", { "cache-control": "no-store" });
  },
};

/** One of a track's versions, for its artist (versions.ts), whether or not it is served to everyone. */
async function version(request, env, ctx) {
  if (request.method === "OPTIONS") return privately(new Response(null, { status: 204, headers: { "access-control-allow-methods": "GET, HEAD, OPTIONS", "access-control-allow-headers": "range" } }));
  if (request.method !== "GET" && request.method !== "HEAD") return text(405, "method not allowed", { allow: "GET, HEAD, OPTIONS" });
  const url = new URL(request.url);
  const file = await versionAt(url.pathname.slice("/v1/versions/".length), env.UPLOAD_CAPABILITY_SECRET);
  if (!file) return privately(text(403, "this address has run out"));
  if (file.startsWith("old/")) return privately(await readOld(request, file, env.OLD_AUDIO));
  const original = file.startsWith("media/") && url.searchParams.has("original") ? "/original" : "";
  return privately(await route(new Request(`${url.origin}/${file}${original}`, { method: request.method, headers: request.headers }), env, ctx));
}

async function route(request, env, ctx) {
  const upload = await routeUpload(request, env) ?? await routeLegacyGated(request, env) ?? await routeGenres(request, env);
  if (upload) return upload;
  const key = new URL(request.url).pathname.slice(1);
  const match = KEY.exec(key);
  if (!match) return text(404, "not found");
  switch (request.method) {
    case "OPTIONS":
      return new Response(null, {
        status: 204,
        headers: {
          ...CORS,
          "access-control-allow-methods": "GET, HEAD, PUT, OPTIONS",
          "access-control-allow-headers": "range, authorization, content-type, x-content-sha256",
          "access-control-max-age": "86400",
        },
      });
    case "GET":
    case "HEAD":
      return read(request, env, key, match[1], ctx);
    case "PUT":
      return write(request, env, key, match[1]);
    default:
      return text(405, "method not allowed", {
        allow: "GET, HEAD, PUT, OPTIONS",
      });
  }
}

async function read(request, env, key, cid, ctx) {
  if (new URL(request.url).searchParams.has("stream")) {
    const start = await streamStart(env.AUDIO, key);
    if (start) return readFrom(start, request, env, key, cid, ctx);
  }
  if (request.method === "HEAD") {
    const head = await env.AUDIO.head(key);
    if (!head) return text(404, "not found");
    const headers = objectHeaders(head, await servedType(env, key, cid, head, ctx));
    headers.set("content-length", String(head.size));
    return new Response(null, { headers });
  }
  let object;
  try {
    object = await env.AUDIO.get(key, {
      range: request.headers,
      onlyIf: request.headers,
    });
  } catch {
    return text(416, "range not satisfiable");
  }
  if (!object) return text(404, "not found");
  const headers = objectHeaders(object, await servedType(env, key, cid, object, ctx));
  if (!("body" in object)) return new Response(null, { status: 304, headers });
  if (!request.headers.has("range") || !object.range) {
    headers.set("content-length", String(object.size));
    return new Response(object.body, { headers });
  }
  const { start, end } = span(object.range, object.size);
  headers.set("content-range", `bytes ${start}-${end}/${object.size}`);
  headers.set("content-length", String(end - start + 1));
  return new Response(object.body, { status: 206, headers });
}

/** `read` for the object without its first `skip` bytes, as if they weren't there. */
async function readFrom(skip, request, env, key, cid, ctx) {
  const head = await env.AUDIO.head(key);
  if (!head) return text(404, "not found");
  const size = head.size - skip;
  const headers = objectHeaders(head, await servedType(env, key, cid, head, ctx));
  const etag = `"${head.etag}-stream"`;
  headers.set("etag", etag);
  if (request.headers.get("if-none-match")?.split(",").some(tag => tag.trim().replace(/^W\//, "") === etag))
    return new Response(null, { status: 304, headers });
  const since = request.headers.get("if-range");
  const asked = !since || since === etag ? requestedSpan(request.headers.get("range"), size) : undefined;
  if (asked === null) return text(416, "range not satisfiable", { "content-range": `bytes */${size}` });
  const { start, end } = asked ?? { start: 0, end: size - 1 };
  headers.set("content-length", String(end - start + 1));
  if (asked) headers.set("content-range", `bytes ${start}-${end}/${size}`);
  const status = asked ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });
  const object = await env.AUDIO.get(key, { range: { offset: skip + start, length: end - start + 1 }, onlyIf: { etagMatches: head.etag } });
  if (!object || !("body" in object)) return text(404, "not found");
  return new Response(object.body, { status, headers });
}

async function write(request, env, key, cid) {
  const claim = await writer(request, env);
  if (!claim) return text(401, "unauthorized");
  const digest = cidDigestHex(cid);
  if (!digest) return text(400, "key must be a raw sha2-256 CIDv1");
  if (request.headers.get("x-content-sha256")?.toLowerCase() !== digest)
    return text(400, "x-content-sha256 must match the key's CID");
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_BYTES)
    return text(413, "content-length required, at most 100 MB");
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^audio\/[a-z0-9.+-]+$/i.test(contentType))
    return text(415, "audio content-type required");
  if (claim !== MIRROR && (claim.sizeBytes !== length || claim.contentType !== contentType))
    return text(403, "the upload capability names a different size or type");
  if (await env.AUDIO.head(key)) return text(200, "exists");
  try {
    const { first, body } = await peek(request.body, length);
    const sniffed = sniffAudioType(first);
    await env.AUDIO.put(key, body, {
      sha256: digest,
      httpMetadata: { contentType: sniffed ?? contentType, cacheControl: IMMUTABLE },
      customMetadata: { [SNIFFED]: sniffed ?? "unknown" },
    });
  } catch (error) {
    return text(422, `rejected: ${error?.message ?? "write failed"}`);
  }
  return text(201, "stored");
}

function objectHeaders(object, type) {
  const headers = new Headers(CORS);
  object.writeHttpMetadata(headers);
  if (type) headers.set("content-type", type);
  if (headers.get("content-type")?.toLowerCase() === "audio/x-flac")
    headers.set("content-type", "audio/flac");
  headers.set("etag", object.httpEtag);
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", IMMUTABLE);
  return headers;
}

/**
 * The type to serve an object written before writes were sniffed: sniffed from its first
 * bytes, with the object rewritten in the background so later reads skip this.
 */
async function servedType(env, key, cid, object, ctx) {
  if (object.customMetadata?.[SNIFFED]) return undefined;
  const start = await env.AUDIO.get(key, { range: { offset: 0, length: SNIFF_BYTES } });
  if (!start) return undefined;
  const sniffed = sniffAudioType(new Uint8Array(await start.arrayBuffer()));
  ctx?.waitUntil(heal(env, key, cid, object, sniffed).catch((error) => console.error(`could not heal ${key}: ${error?.message ?? error}`)));
  return sniffed;
}

async function heal(env, key, cid, object, sniffed) {
  const digest = cidDigestHex(cid);
  const current = await env.AUDIO.get(key);
  if (!digest || !current || current.customMetadata?.[SNIFFED]) return;
  const { readable, writable } = new FixedLengthStream(current.size);
  const copied = current.body.pipeTo(writable);
  const contentType = sniffed ?? current.httpMetadata?.contentType ?? object.httpMetadata?.contentType;
  await env.AUDIO.put(key, readable, {
    sha256: digest,
    onlyIf: { etagMatches: current.etag },
    httpMetadata: { ...current.httpMetadata, ...(contentType ? { contentType } : {}), cacheControl: IMMUTABLE },
    customMetadata: { ...current.customMetadata, [SNIFFED]: sniffed ?? "unknown" },
  });
  await copied;
}

/** The body's first bytes to sniff, and the whole body again, still of its declared length. */
async function peek(stream, length) {
  const reader = stream.getReader();
  const chunks = [];
  let seen = 0;
  while (seen < SNIFF_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    seen += value.byteLength;
  }
  const first = new Uint8Array(seen);
  let offset = 0;
  for (const chunk of chunks) { first.set(chunk, offset); offset += chunk.byteLength; }
  const { readable, writable } = new FixedLengthStream(length);
  const writer = writable.getWriter();
  (async () => {
    try {
      for (const chunk of chunks) await writer.write(chunk);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await writer.write(value);
      }
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => {});
    }
  })();
  return { first: first.subarray(0, SNIFF_BYTES), body: readable };
}

function span(range, size) {
  if (typeof range.suffix === "number")
    return { start: Math.max(size - range.suffix, 0), end: size - 1 };
  const start = range.offset ?? 0;
  const end =
    range.length == null
      ? size - 1
      : Math.min(start + range.length, size) - 1;
  return { start, end };
}

const MIRROR = Symbol("mirror");

// The mirror's shared token, or a coordinator upload capability for unprocessed public audio.
async function writer(request, env) {
  if (env.UPLOAD_TOKEN && (await authorized(request, env.UPLOAD_TOKEN))) return MIRROR;
  const bearer = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  const claim = await verifyCapability(bearer || null, env.UPLOAD_CAPABILITY_SECRET);
  return claim && !claim.processing ? claim : null;
}

async function authorized(request, token) {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const encoder = new TextEncoder();
  const [given, expected] = await Promise.all(
    [header.slice(7), token].map((value) =>
      crypto.subtle.digest("SHA-256", encoder.encode(value)),
    ),
  );
  return crypto.subtle.timingSafeEqual(given, expected);
}

function text(status, body, extra = {}) {
  return new Response(body, { status, headers: { ...CORS, ...extra } });
}
