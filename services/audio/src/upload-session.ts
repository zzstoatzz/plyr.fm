import { needsProcessing, sniffAudioType } from "./audio-sniff.ts";
import { MAX_UPLOAD_BYTES, PART_BYTES, sameUpload, ownerHash, reservedBytes } from "./upload-capability.ts";

import type { UploadClaim } from "./upload-capability.ts";
export type ProcessingFailure = "output_budget_exceeded" | "executor_failed" | "lease_expired";
export type UploadSession = Omit<UploadClaim, "expiresAt"> & {
  audioUrl: string; key: string; state: "starting" | "transferring" | "completing" | "processing" | "complete" | "published" | "cancelling" | "cancelled";
  parts: Record<number, { sha256: string; etag?: string }>; createdAt: number; nextCheck: number | null;
  starts: number; checks: number; multipartId?: string;
  rendition?: { duration: number; sizeBytes: number };
  processingFailure?: ProcessingFailure;
  /** What the first part's bytes are, when they name a container; served over the claimed contentType. */
  sniffedType?: string;
  /** When an upload nobody finished lets go of its bytes and its place in the owner's limit. */
  expireAt?: number;
};
/** `elsewhere`: the record exists but names other audio (a replacement stopped, a create that lost its address), so nothing names this upload's */
type Inspection = (session: UploadSession) => Promise<"published" | "absent" | "conflict" | "elsewhere">;
type Process = (session: UploadSession, retry: boolean) => Promise<{ ready: boolean; nextCheck: number | null; artifact?: { duration: number; sizeBytes: number }; failure?: ProcessingFailure }>;
type Discard = (session: UploadSession) => Promise<void>;
const DAY = 86400000;
// an upload that stopped moving waits this long for its owner to publish or cancel it, then goes
const UNFINISHED_TRANSFER = DAY;
const UNPUBLISHED_UPLOAD = 7 * DAY;
// a conversion that can't reach the converter keeps asking, backing off to this, for about a day
const PROCESSING_BACKOFF_CAP = 600000;
const PROCESSING_CHECKS = 160;
// an album uploads one track while earlier ones convert, so several can be open at once; bytes stay capped at two full-size uploads
const ACTIVE_LIMIT = 12;
const ACTIVE_BYTES = 2 * MAX_UPLOAD_BYTES;
const MAX_ATTEMPTS = 20;

export class UploadFailure extends Error {
  constructor(public status: number, message: string) { super(message); this.status = status; }
}

/** R2's answer when a multipart upload is already gone: completed, aborted or never made. */
export function absentMultipart(error: unknown) {
  return error instanceof Error && (("code" in error && error.code === 10024 && "action" in error && error.action === "abortMultipartUpload")
    || /^abortMultipartUpload: .+ \(10024\)$/.test(error.message));
}

function allParts(session: UploadSession) {
  const count = Math.ceil(session.sizeBytes / PART_BYTES);
  for (let number = 1; number <= count; number++) if (!session.parts[number]?.etag) return false;
  return true;
}

export class UploadSessions {
  busy = false;
  private waiting: (() => void)[] = [];
  constructor(private storage: DurableObjectStorage, private bucket: R2Bucket, private inspect: Inspection, private now = Date.now, private process?: Process, private discard?: Discard) {}

  async exclusive<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw new UploadFailure(408, "upload request aborted");
    if (this.busy) await this.wait(signal);
    else this.busy = true;
    try {
      if (signal?.aborted) throw new UploadFailure(408, "upload request aborted");
      return await operation();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.busy = false;
    }
  }

  private wait(signal?: AbortSignal): Promise<void> {
    if (this.waiting.length >= 2) return Promise.reject(new UploadFailure(409, "upload operation in progress"));
    return new Promise((resolve, reject) => {
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      const ready = () => { cleanup(); resolve(); };
      const fail = (error: UploadFailure) => {
        const index = this.waiting.indexOf(ready);
        if (index !== -1) this.waiting.splice(index, 1);
        cleanup(); reject(error);
      };
      const abort = () => fail(new UploadFailure(408, "upload request aborted"));
      const timer = setTimeout(() => fail(new UploadFailure(409, "upload operation in progress")), 20000);
      this.waiting.push(ready);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }

  async load(id: string) { return await this.storage.get<UploadSession>(`session:${id}`); }

  async save(session: UploadSession) {
    const active = await this.storage.get<string[]>("active") ?? [];
    const next = active.filter(id => id !== session.uploadId);
    const open = session.state !== "published" && session.state !== "cancelled";
    if (open) next.push(session.uploadId);
    // nothing will move it on its own any more: it stays for its owner to recover, but not forever
    if (open && session.nextCheck == null) session.expireAt ??= session.createdAt + (["starting", "transferring"].includes(session.state) ? UNFINISHED_TRANSFER : UNPUBLISHED_UPLOAD);
    const due = open ? session.nextCheck ?? session.expireAt : undefined;
    if (due != null) {
      const alarm = await this.storage.getAlarm();
      if (alarm == null || due < alarm) await this.storage.setAlarm(due);
    }
    await this.storage.put({ [`session:${session.uploadId}`]: session, active: next });
  }

  view(session: UploadSession) {
    return {
      state: session.state,
      recoveryRequired: !["published", "cancelled"].includes(session.state) && session.nextCheck === null,
      reservedBytes: ["published", "cancelled"].includes(session.state) ? 0 : reservedBytes(session),
      processing: session.processing ?? undefined,
      processingFailure: session.processingFailure,
      rendition: session.rendition ? { ...session.rendition, contentType: "audio/mpeg", fileType: "mp3" } : undefined,
      partSizeBytes: PART_BYTES,
      partCount: Math.ceil(session.sizeBytes / PART_BYTES),
      receivedParts: Object.entries(session.parts).filter(([, part]) => part.etag).map(([number, part]) => ({ number: Number(number), sha256: part.sha256 })),
      reservedDigests: Object.entries(session.parts).map(([number, part]) => ({ number: Number(number), sha256: part.sha256 })),
      audioUrl: ["complete", "published"].includes(session.state) ? session.audioUrl : undefined,
    };
  }

  async start(claim: UploadClaim, audioUrl: string) {
    let session = await this.load(claim.uploadId);
    if (session) {
      if (!sameUpload(session, claim)) throw new UploadFailure(409, "upload reservation differs");
      if (session.state === "cancelled") throw new UploadFailure(410, "upload cancelled");
    } else {
      const active = await this.storage.get<string[]>("active") ?? [];
      const sessions = await Promise.all(active.map(id => this.load(id)));
      // finished bytes waiting to be published hold storage, not a slot: a week of abandoned ones must not lock the owner out
      const moving = sessions.filter(item => item?.state !== "complete").length;
      if (moving >= ACTIVE_LIMIT || sessions.reduce((sum, item) => sum + (item ? reservedBytes(item) : MAX_UPLOAD_BYTES), reservedBytes(claim)) > ACTIVE_BYTES)
        throw new UploadFailure(429, "active upload limit reached");
      const { expiresAt, ...reservation } = claim;
      session = { ...reservation, audioUrl, key: `uploads/${await ownerHash(claim.owner)}/${claim.uploadId}`, state: "starting", parts: {}, createdAt: this.now(), nextCheck: this.now() + DAY, starts: 0, checks: 0 };
      await this.save(session);
    }
    if (session.state === "starting") {
      if (session.starts >= 3) throw new UploadFailure(409, "upload start needs cancellation");
      session.starts += 1;
      await this.save(session);
      const upload = await this.bucket.createMultipartUpload(session.key, {
        httpMetadata: { contentType: session.contentType },
        customMetadata: { owner: session.owner, uploadId: session.uploadId },
      });
      session.multipartId = upload.uploadId;
      session.state = "transferring";
      await this.save(session);
    }
    return this.view(session);
  }

  async part(session: UploadSession, number: number, request: Request) {
    if (session.state !== "transferring") throw new UploadFailure(409, "upload not accepting parts");
    const count = Math.ceil(session.sizeBytes / PART_BYTES);
    if (!Number.isInteger(number) || number < 1 || number > count) throw new UploadFailure(400, "invalid part number");
    const expected = number === count ? session.sizeBytes - PART_BYTES * (count - 1) : PART_BYTES;
    const length = request.headers.get("content-length");
    if (length !== null && Number(length) !== expected) throw new UploadFailure(400, "incorrect part size");
    const bytes = await boundedBody(request, expected);
    const sha256 = hex(await crypto.subtle.digest("SHA-256", bytes));
    const old = session.parts[number];
    if (old && old.sha256 !== sha256) throw new UploadFailure(409, "part differs from reserved bytes");
    if (old?.etag) return { number, sha256 };
    if (number === 1) {
      const head = new Uint8Array(bytes);
      // the bytes decide: audio no browser plays everywhere is never stored as the playable copy
      if (!session.processing && needsProcessing(head)) throw new UploadFailure(422, "this audio needs an mp3 playback copy; upload it again to convert it");
      session.sniffedType = sniffAudioType(head);
    }
    session.parts[number] = { sha256 };
    await this.save(session);
    const receipt = await this.bucket.resumeMultipartUpload(session.key, session.multipartId ?? "").uploadPart(number, bytes);
    session.parts[number] = { sha256, etag: receipt.etag };
    // Every part in: let the alarm finish (and start processing) even if the client is suspended, e.g. an iOS background upload.
    if (allParts(session)) session.nextCheck = this.now() + 1000;
    await this.save(session);
    return { number, sha256 };
  }

  async recoverComplete(session: UploadSession): Promise<UploadSession["state"]> {
    if (session.state !== "completing") return session.state;
    const object = await this.bucket.head(session.key);
    if (object) {
      if (object.size !== session.sizeBytes || object.customMetadata?.owner !== session.owner || object.customMetadata?.uploadId !== session.uploadId)
        throw new UploadFailure(409, "completed object differs from reservation");
      session.state = session.processing ? "processing" : "complete";
      session.nextCheck = this.now() + 1000;
      await this.save(session);
    }
    return session.state;
  }

  async finish(session: UploadSession) {
    const state = await this.recoverComplete(session);
    if (state === "processing") return this.progress(session);
    if (["complete", "published"].includes(session.state)) return this.view(session);
    if (!["transferring", "completing"].includes(session.state)) throw new UploadFailure(409, "upload cannot finish");
    const count = Math.ceil(session.sizeBytes / PART_BYTES);
    const parts: R2UploadedPart[] = [];
    for (let number = 1; number <= count; number++) {
      const etag = session.parts[number]?.etag;
      if (!etag) throw new UploadFailure(409, "upload has missing parts");
      parts.push({ partNumber: number, etag });
    }
    session.state = "completing";
    session.nextCheck = this.now() + 1000;
    await this.save(session);
    await this.bucket.resumeMultipartUpload(session.key, session.multipartId ?? "").complete(parts);
    if (await this.recoverComplete(session) === "processing") return this.progress(session);
    return this.view(session);
  }

  async progress(session: UploadSession, retry = false) {
    if (session.state !== "processing") throw new UploadFailure(409, "upload is not processing");
    if (!this.process) throw new UploadFailure(503, "processing unavailable");
    const result = await this.process(session, retry);
    session.processingFailure = result.failure;
    if (result.ready) { session.state = "complete"; session.rendition = result.artifact; }
    session.checks = 0;
    session.nextCheck = result.nextCheck;
    await this.save(session);
    return this.view(session);
  }

  async activate(session: UploadSession) {
    await this.recoverComplete(session);
    if (session.state === "published") return this.view(session);
    if (session.state !== "complete") throw new UploadFailure(409, "upload not complete");
    const result = await this.inspect(session);
    if (result === "published") {
      session.state = "published";
      session.nextCheck = null;
      await this.save(session);
    }
    return this.view(session);
  }

  async cancel(session: UploadSession) {
    await this.recoverComplete(session);
    if (session.state === "published") throw new UploadFailure(409, "published audio cannot be cancelled");
    if (session.state === "cancelled") return this.view(session);
    if (["complete", "completing", "processing"].includes(session.state)) {
      // stored bytes go only while no record names them; the owner cancelling is the only one who writes that record
      const result = await this.inspect(session);
      if (result !== "absent" && result !== "elsewhere") throw new UploadFailure(409, "publication must be resolved before cancellation");
      await this.discard?.(session);
    }
    session.state = "cancelling";
    await this.save(session);
    if (session.multipartId) {
      try { await this.bucket.resumeMultipartUpload(session.key, session.multipartId).abort(); }
      catch (error) { if (!absentMultipart(error)) throw error; }
    }
    await this.bucket.delete(session.key);
    session.state = "cancelled";
    session.nextCheck = null;
    await this.save(session);
    return this.view(session);
  }

  /**
   * Moves every due upload along, each under the lock on its own, so a part streaming in for the
   * next track waits for one upload's check at most, never for the whole owner's list.
   */
  async alarm() {
    let contended = false;
    for (const id of await this.storage.get<string[]>("active") ?? []) {
      await this.exclusive(() => this.check(id)).catch(() => { contended = true; });
    }
    const remaining = await Promise.all((await this.storage.get<string[]>("active") ?? []).map(id => this.load(id)));
    const times = remaining.map(session => session?.nextCheck ?? session?.expireAt).filter(time => time != null);
    if (contended) times.push(this.now() + 5000);
    if (times.length) await this.storage.setAlarm(Math.min(...times));
  }

  private async check(id: string) {
    const session = await this.load(id);
    if (!session || ["published", "cancelled"].includes(session.state)) return;
    if (session.nextCheck == null) {
      if (session.expireAt != null && session.expireAt <= this.now()) await this.expire(session);
      return;
    }
    if (session.nextCheck > this.now()) return;
    if (session.state === "processing") {
      // an outage (converter or network) pauses the conversion; it never uses up the upload
      try { await this.progress(session); }
      catch {
        session.checks += 1;
        session.nextCheck = session.checks < PROCESSING_CHECKS ? this.now() + Math.min(PROCESSING_BACKOFF_CAP, 30000 * 2 ** Math.min(session.checks, 5)) : null;
        await this.save(session);
      }
      return;
    }
    try {
      if (session.state === "transferring" && allParts(session)) await this.finish(session);
      await this.recoverComplete(session);
      if (session.state === "completing") await this.finish(session);
      if (session.state === "complete") await this.activate(session);
      if (["starting", "transferring", "cancelling"].includes(session.state) && this.now() >= session.createdAt + UNFINISHED_TRANSFER) await this.cancel(session);
    } catch { /* Persisted intent is retried by the bounded alarm. */ }
    if (!["published", "cancelled"].includes(session.state)) {
      session.checks += 1;
      session.nextCheck = session.checks < MAX_ATTEMPTS ? this.now() + Math.min(3600000, 1000 * 2 ** session.checks) : null;
      await this.save(session);
    }
  }

  /** An upload nobody finished: its bytes go unless a record names them, in which case it is published after all. */
  private async expire(session: UploadSession) {
    try { await this.cancel(session); }
    catch {
      const result = await this.inspect(session).catch(() => undefined);
      if (result === "published" && session.state === "complete") return void await this.activate(session);
      session.expireAt = this.now() + DAY;
      await this.save(session);
    }
  }
}

export async function boundedBody(request: Request, expected: number) {
  if (!request.body) throw new UploadFailure(400, "missing part bytes");
  const reader = request.body.getReader();
  const bytes = new Uint8Array(expected);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > expected - offset) throw new UploadFailure(413, "part too large");
      bytes.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== expected) throw new UploadFailure(400, "incomplete part");
    return bytes;
  } finally {
    await reader.cancel();
  }
}

function hex(buffer: ArrayBuffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("");
}
