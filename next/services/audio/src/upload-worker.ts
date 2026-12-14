import { DurableObject } from "cloudflare:workers";
import { ownerHash, verifyCapability, sameUpload } from "./upload-capability.ts";
import { UploadFailure, UploadSessions, boundedBody } from "./upload-session.ts";
import type { UploadSession } from "./upload-session.ts";
import type { UploadClaim } from "./upload-capability.ts";
import { ProcessingJobs } from "./processing-jobs.ts";
import { verifyProcessing } from "./processing-capability.ts";

export interface UploadEnv {
  AUDIO: R2Bucket;
  UPLOADS: DurableObjectNamespace<OwnerUploads>;
  UPLOAD_CAPABILITY_SECRET: string;
  UPLOAD_INSPECT_URL: string;
  UPLOAD_ALLOWED_ORIGINS: string;
  PROCESSING_TRANSCODER_URL?: string;
  PROCESSING_TRANSCODER_KEY?: string;
}

export class OwnerUploads extends DurableObject<UploadEnv> {
  private sessions: UploadSessions;
  private processing: ProcessingJobs;
  constructor(ctx: DurableObjectState, env: UploadEnv) {
    super(ctx, env);
    const origin = env.PROCESSING_TRANSCODER_URL;
    const auth = env.PROCESSING_TRANSCODER_KEY;
    this.processing = new ProcessingJobs(ctx.storage, env.AUDIO, origin === "https://plyr-next-processing.fly.dev/v1/processing" && auth && auth.length >= 32 ? {
      secret: env.UPLOAD_CAPABILITY_SECRET, url: origin, auth,
    } : null);
    this.sessions = new UploadSessions(ctx.storage, env.AUDIO, session => this.inspect(session), Date.now, (session, retry) => this.processing.advance(session, retry),
      session => this.processing.discard(session.uploadId));
  }

  private async inspect(session: UploadSession) {
    const response = await fetch(this.env.UPLOAD_INSPECT_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.env.UPLOAD_CAPABILITY_SECRET}` },
      body: JSON.stringify({ owner: session.owner, recordUri: session.recordUri, audioUrl: session.audioUrl }),
      signal: AbortSignal.timeout(15000),
      redirect: "manual",
    });
    if (!response.ok) throw new UploadFailure(503, "record authority unavailable");
    const result: unknown = await response.json();
    if (result !== null && typeof result === "object" && "state" in result && (result.state === "published" || result.state === "absent" || result.state === "conflict" || result.state === "elsewhere")) return result.state;
    throw new UploadFailure(503, "invalid authority response");
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const mediaPath = new URL(request.url).pathname.split("/");
      if (mediaPath[1] === "media" && [4, 5].includes(mediaPath.length)) return await this.media(request, mediaPath[3], mediaPath[4]);
      if (mediaPath[1] === "v1" && mediaPath[2] === "processing") return await this.processingCallback(request, mediaPath);
      const url = new URL(request.url);
      const pieces = url.pathname.split("/");
      const claim = await verifyCapability(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null, this.env.UPLOAD_CAPABILITY_SECRET);
      if (!claim || pieces[3] !== await ownerHash(claim.owner) || pieces[4] !== claim.uploadId) throw new UploadFailure(403, "invalid upload capability");
      // reading status changes nothing, so it never queues behind a part still streaming in for another track
      if (request.method === "GET" && pieces.length === 5) return Response.json(await this.status(claim));
      return await this.sessions.exclusive(async () => {
        const base = `${url.origin}/media/${pieces[3]}/${claim.uploadId}`;
        if (request.method === "POST" && pieces.length === 5) {
          if (claim.processing && ((this.env.PROCESSING_TRANSCODER_KEY?.length ?? 0) < 32 || this.env.PROCESSING_TRANSCODER_URL !== "https://plyr-next-processing.fly.dev/v1/processing")) throw new UploadFailure(503, "processing is not configured");
          return Response.json(await this.sessions.start(claim, base));
        }
        const session = await this.owned(claim);
        if (request.method === "PUT" && pieces[5] === "parts" && pieces.length === 7) return Response.json(await this.sessions.part(session, Number(pieces[6]), request));
        if (request.method === "POST" && pieces[5] === "finish" && pieces.length === 6) return Response.json(await this.sessions.finish(session));
        if (request.method === "POST" && pieces[5] === "activate" && pieces.length === 6) return Response.json(await this.sessions.activate(session));
        if (request.method === "POST" && pieces[5] === "retry-processing" && pieces.length === 6) return Response.json(await this.sessions.progress(session, true));
        if (request.method === "DELETE" && pieces.length === 5) return Response.json(await this.sessions.cancel(session));
        throw new UploadFailure(405, "method not allowed");
      }, request.signal);
    } catch (error) {
      return Response.json({ error: error instanceof UploadFailure ? error.message : "upload unavailable" }, { status: error instanceof UploadFailure ? error.status : 503 });
    }
  }

  /** A finished rendition lands on the next alarm rather than the 30-second check, so the client sees it at once. */
  private async landSoon(uploadId: string) {
    await this.sessions.exclusive(async () => {
      const session = await this.sessions.load(uploadId);
      if (session?.state !== "processing") return;
      session.nextCheck = Date.now() + 500;
      await this.sessions.save(session);
    }).catch(() => undefined);
  }

  private async owned(claim: UploadClaim) {
    const session = await this.sessions.load(claim.uploadId);
    if (!session) throw new UploadFailure(404, "upload not found");
    if (!sameUpload(session, claim)) throw new UploadFailure(403, "upload reservation mismatch");
    return session;
  }

  private async status(claim: UploadClaim) {
    const session = await this.owned(claim);
    const job = session.processing ? await this.processing.load(session.uploadId) : undefined;
    return { ...this.sessions.view(session), ...(job ? { processingGeneration: job.claim.generation } : {}), ...(job?.failure ? { processingFailure: job.failure,
      recoveryRequired: session.nextCheck === null || job.failure === "output_budget_exceeded" || job.phase === "recovery" } : {}) };
  }

  private async processingCallback(request: Request, pieces: string[]) {
    const claim = await verifyProcessing(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null, this.env.UPLOAD_CAPABILITY_SECRET);
    if (!claim || pieces[3] !== claim.uploadId || pieces[4] !== String(claim.generation)) throw new UploadFailure(403, "invalid processing capability");
    const session = await this.sessions.load(claim.uploadId);
    if (!session || await ownerHash(session.owner) !== claim.ownerHash || !session.processing) throw new UploadFailure(403, "processing owner mismatch");
    if (request.method === "GET" && pieces[5] === "source" && pieces.length === 6) return this.processing.source(claim, session);
    if (request.method === "POST" && pieces[5] === "heartbeat" && pieces.length === 6) await this.processing.heartbeat(claim);
    else if (request.method === "PUT" && pieces[5] === "parts" && pieces.length === 7) await this.processing.part(claim, session, Number(pieces[6]), request);
    else if (request.method === "POST" && ["complete", "failed"].includes(pieces[5]) && pieces.length === 6) {
      const length = Number(request.headers.get("content-length"));
      if (!Number.isSafeInteger(length) || length <= 0 || length > 65536) throw new UploadFailure(413, "processing completion too large");
      const bytes = await boundedBody(request, length);
      const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (pieces[5] === "failed") await this.processing.failed(claim, value);
      else {
        await this.processing.complete(claim, session, value);
        await this.landSoon(claim.uploadId);
      }
    } else throw new UploadFailure(405, "method not allowed");
    return new Response(null, { status: 204 });
  }

  private async media(request: Request, id: string, variant?: string): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405 });
    if (variant !== undefined && variant !== "original" && variant !== "manifest") return new Response(null, { status: 404 });
    const session = await this.sessions.load(id);
    if (!session || session.state !== "published") return new Response(null, { status: 404 });
    const job = session.processing ? await this.processing.load(id) : undefined;
    if (session.processing && job?.phase !== "ready") return new Response(null, { status: 404 });
    if (variant === "manifest") return request.method === "HEAD" ? new Response(null, { headers: { "content-type": "application/json" } }) : Response.json({
      processed: !!job,
      original: { url: `${session.audioUrl}/original`, contentType: session.sniffedType ?? session.contentType, fileType: session.fileType, sizeBytes: session.sizeBytes },
      playback: { url: session.audioUrl, contentType: job ? "audio/mpeg" : session.sniffedType ?? session.contentType, sizeBytes: job?.outputSize ?? session.sizeBytes, duration: job?.duration },
    });
    const key = variant === "original" ? session.key : job?.key ?? session.key;
    const contentType = variant === "original" || !job ? session.sniffedType ?? session.contentType : "audio/mpeg";
    let read: R2ObjectBody | null;
    try { read = request.method === "HEAD" ? null : await this.env.AUDIO.get(key, { range: request.headers }); }
    catch { return new Response(null, { status: 416 }); }
    const object = read ?? (request.method === "HEAD" ? await this.env.AUDIO.head(key) : null);
    if (!object) return new Response(null, { status: 404 });
    const headers = new Headers({ "content-type": contentType, "x-content-type-options": "nosniff", "accept-ranges": "bytes", etag: object.httpEtag, "cache-control": "public, max-age=300" });
    if (variant === "original") headers.set("content-disposition", `attachment; filename="original.${session.fileType}"`);
    else if (new URL(request.url).searchParams.get("download") === "1") headers.set("content-disposition", `attachment; filename="audio.${job ? "mp3" : session.fileType}"`);
    let size = object.size;
    let status = 200;
    if (request.method !== "HEAD" && request.headers.has("range") && object.range) {
      const range = object.range;
      const suffix = "suffix" in range && typeof range.suffix === "number" ? range.suffix : null;
      const start = suffix !== null ? Math.max(0, size - suffix) : "offset" in range ? range.offset ?? 0 : 0;
      const length = "length" in range ? range.length : null;
      const end = suffix !== null || length == null ? size - 1 : Math.min(size, start + length) - 1;
      headers.set("content-range", `bytes ${start}-${end}/${size}`);
      size = end - start + 1;
      status = 206;
    }
    headers.set("content-length", String(size));
    return new Response(read?.body ?? null, { status, headers });
  }

  async alarm() { await this.sessions.alarm(); }
}

export async function routeUpload(request: Request, env: UploadEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/v1/processing/")) {
    const claim = await verifyProcessing(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null, env.UPLOAD_CAPABILITY_SECRET);
    if (!claim || !env.UPLOADS) return new Response(null, { status: 403 });
    return env.UPLOADS.get(env.UPLOADS.idFromName(claim.ownerHash)).fetch(request);
  }
  const match = /^\/(?:v1\/uploads|media)\/([a-f0-9]{64})\/([0-9a-f-]{36})(?:\/.*)?$/.exec(url.pathname);
  if (!match) return null;
  const origin = request.headers.get("origin");
  const media = url.pathname.startsWith("/media/");
  if (!media && origin && !env.UPLOAD_ALLOWED_ORIGINS?.split(",").map(value => value.trim()).includes(origin)) return new Response(null, { status: 403 });
  const cors = { "access-control-allow-origin": media ? "*" : origin ?? "null", "access-control-expose-headers": "accept-ranges, content-length, content-range, etag, content-disposition", "x-content-type-options": "nosniff" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "access-control-allow-methods": media ? "GET, HEAD, OPTIONS" : "GET, POST, PUT, DELETE, OPTIONS", "access-control-allow-headers": "authorization, content-type, range" } });
  if (!env.UPLOADS) return new Response(null, { status: 503 });
  if (media) {
    const pieces = url.pathname.split("/");
    if (!(pieces.length === 4 || (pieces.length === 5 && ["original", "manifest"].includes(pieces[4]))) || !await env.AUDIO.head(`uploads/${match[1]}/${match[2]}`)) return new Response(null, { status: 404, headers: cors });
  } else {
    const claim = await verifyCapability(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null, env.UPLOAD_CAPABILITY_SECRET);
    if (!claim || claim.uploadId !== match[2] || await ownerHash(claim.owner) !== match[1]) return new Response(null, { status: 403, headers: cors });
  }
  const response = await env.UPLOADS.get(env.UPLOADS.idFromName(match[1])).fetch(request);
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}
