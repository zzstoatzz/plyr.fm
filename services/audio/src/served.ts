// Files this worker keeps but doesn't serve.
//
//   PUT /v1/served/audio/{cid}            bearer UPLOAD_TOKEN, { served: boolean, turn: number }
//   PUT /v1/served/media/{owner}/{upload} (every copy of that upload: playback, original, manifest)
//   PUT /v1/served/images/{cid}           a cover, at every size
//   PUT /v1/served/old/{name}             the first plyr.fm's https://audio.plyr.fm/audio/{name}
//
//   DELETE /v1/served/{file}?turn={number}   the same, for a file that isn't served: its bytes go for good
//
// The ingester decides, from the public records that name a file (services/api/src/internal/delivery/
// served_files.zig). Until it says delete, the bytes stay where they are; a small object beside them says whether they're served, so
// changing back is one write. A file nobody ever said anything about is served.
//
// Each decision carries its turn, a number that only goes up. One that arrives late, after a newer one, is refused.

const FILE = /^\/((?:audio|images)\/b[a-z2-7]{58}|media\/[a-f0-9]{64}\/[0-9a-f-]{36})(?:\/[^/]+)?$/;
const OLD = /^old\/[0-9a-zA-Z_-]{1,64}\.[0-9a-z]{2,5}$/;
const DECISION = /^\/v1\/served(\/.+)$/;
const marker = (file: string) => `served/${file}`;

/** The file a public address names, or null for any other path. */
export const fileAt = (pathname: string): string | null => FILE.exec(pathname)?.[1] ?? null;

/** The file a decision is about, or null when `pathname` isn't one. */
export const decidedFile = (pathname: string): string | null => {
  const path = DECISION.exec(pathname)?.[1];
  if (path && OLD.test(path.slice(1))) return path.slice(1);
  const file = path ? fileAt(path) : null;
  return file && path === `/${file}` ? file : null;
};

export async function isServed(bucket: Pick<R2Bucket, "head">, file: string): Promise<boolean> {
  return (await bucket.head(marker(file)))?.customMetadata?.served !== "no";
}

/** `https://audio.plyr.fm/audio/{name}`: the first plyr.fm's bucket and its edge cache, behind this worker's route. */
export async function oldFile(bucket: Pick<R2Bucket, "head">, request: Request, origin: typeof fetch = fetch): Promise<Response> {
  const file = `old${new URL(request.url).pathname.slice("/audio".length)}`;
  if (!OLD.test(file)) return origin(request);
  // most of the catalog plays from here, often from the cache: a bucket that can't answer doesn't stop it
  const served = isServed(bucket, file).catch(error => { console.warn(`could not ask about ${file}: ${error}`); return true; });
  const response = await origin(request);
  if (await served) return response;
  void response.body?.cancel();
  return new Response("not found", { status: 404, headers: { "access-control-allow-origin": "*", "cache-control": "no-store" } });
}

/**
 * Deletes a file that isn't served. The marker stays, so it isn't served if it is ever stored again before the
 * ingester says so. The first plyr.fm's bucket is never written to from here.
 */
export async function remove(audio: Pick<R2Bucket, "head" | "put" | "list" | "delete">, images: Pick<R2Bucket, "list" | "delete">, file: string, asked: string | null): Promise<Response> {
  const turn = /^[1-9]\d{0,14}$/.test(asked ?? "") ? Number(asked) : 0;
  if (!turn) return new Response("turn required", { status: 400 });
  if (OLD.test(file)) return new Response("not kept here", { status: 403 });
  if (await isServed(audio, file)) return new Response("still served", { status: 409 });
  const stands = await write(audio, file, "no", turn);
  if (!stands.ok) return stands;
  const [kind, ...name] = file.split("/");
  const id = name.join("/");
  // an upload is kept as it came in, and as converted for playback; a cover, in every size it was asked for
  const places = kind === "media" ? [[audio, `uploads/${id}`], [audio, `processing/${id}/`]] as const
    : kind === "images" ? [[images, file]] as const : [[audio, file]] as const;
  for (const [bucket, prefix] of places) {
    for (let cursor: string | undefined, more = true; more;) {
      const page = await bucket.list({ prefix, cursor });
      // names have a fixed length, so nothing else starts with one
      if (page.objects.length) await bucket.delete(page.objects.map(object => object.key));
      more = page.truncated;
      cursor = page.truncated ? page.cursor : undefined;
    }
  }
  return new Response("gone", { status: 200 });
}

export async function decide(bucket: Pick<R2Bucket, "head" | "put">, file: string, request: Request): Promise<Response> {
  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== "object" || !("served" in body) || typeof body.served !== "boolean"
    || !("turn" in body) || typeof body.turn !== "number" || !Number.isSafeInteger(body.turn) || body.turn < 1)
    return new Response("served and turn required", { status: 400 });
  return write(bucket, file, body.served ? "yes" : "no", body.turn);
}

async function write(bucket: Pick<R2Bucket, "head" | "put">, file: string, served: "yes" | "no", number: number): Promise<Response> {
  const turn = String(number);
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await bucket.head(marker(file));
    if (current && Number(current.customMetadata?.turn) > number) return new Response("a newer decision stands", { status: 409 });
    // the turn is in the bytes too, so the etag changes with it and a write between the read and this one is noticed
    const written = await bucket.put(marker(file), `${turn} ${served}`, {
      customMetadata: { served, turn },
      onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
    });
    if (written) return new Response(served, { status: 200 });
  }
  return new Response("busy", { status: 503 });
}
