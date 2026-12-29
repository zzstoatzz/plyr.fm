// Files this worker keeps but doesn't serve.
//
//   PUT /v1/served/audio/{cid}            bearer UPLOAD_TOKEN, { served: boolean, turn: number }
//   PUT /v1/served/media/{owner}/{upload} (every copy of that upload: playback, original, manifest)
//
// The ingester decides, from the public records that name a file (services/api/src/internal/delivery/
// served_files.zig). The bytes stay where they are; a small object beside them says whether they're served, so
// changing back is one write. A file nobody ever said anything about is served.
//
// Each decision carries its turn, a number that only goes up. One that arrives late, after a newer one, is refused.

const FILE = /^\/(audio\/b[a-z2-7]{58}|media\/[a-f0-9]{64}\/[0-9a-f-]{36})(?:\/[^/]+)?$/;
const DECISION = /^\/v1\/served(\/.+)$/;
const marker = (file: string) => `served/${file}`;

/** The file a public address names, or null for any other path. */
export const fileAt = (pathname: string): string | null => FILE.exec(pathname)?.[1] ?? null;

/** The file a decision is about, or null when `pathname` isn't one. */
export const decidedFile = (pathname: string): string | null => {
  const path = DECISION.exec(pathname)?.[1];
  const file = path ? fileAt(path) : null;
  return file && path === `/${file}` ? file : null;
};

export async function isServed(bucket: Pick<R2Bucket, "head">, file: string): Promise<boolean> {
  return (await bucket.head(marker(file)))?.customMetadata?.served !== "no";
}

export async function decide(bucket: Pick<R2Bucket, "head" | "put">, file: string, request: Request): Promise<Response> {
  const body: unknown = await request.json().catch(() => null);
  if (body === null || typeof body !== "object" || !("served" in body) || typeof body.served !== "boolean"
    || !("turn" in body) || typeof body.turn !== "number" || !Number.isSafeInteger(body.turn) || body.turn < 1)
    return new Response("served and turn required", { status: 400 });
  const served = body.served ? "yes" : "no";
  const turn = String(body.turn);
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await bucket.head(marker(file));
    if (current && Number(current.customMetadata?.turn) > body.turn) return new Response("a newer decision stands", { status: 409 });
    // the turn is in the bytes too, so the etag changes with it and a write between the read and this one is noticed
    const written = await bucket.put(marker(file), `${turn} ${served}`, {
      customMetadata: { served, turn },
      onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
    });
    if (written) return new Response(served, { status: 200 });
  }
  return new Response("busy", { status: 503 });
}
