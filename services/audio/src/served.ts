// Files this worker keeps but doesn't serve.
//
//   PUT /v1/served/audio/{cid}            bearer UPLOAD_TOKEN, { served: boolean, turn: number }
//   PUT /v1/served/media/{owner}/{upload} (every copy of that upload: playback, original, manifest)
//   PUT /v1/served/images/{cid}           a cover, at every size
//   PUT /v1/served/old/{name}             the first plyr.fm's https://audio.plyr.fm/audio/{name}
//
//   DELETE /v1/served/{file}?turn={number}   the same, for a file that isn't served: its bytes go for good
//
//   GET /v1/served/{file}                 how big the audio is and when it came (versions.ts)
//
// The ingester decides, from the public records that name a file (services/api/src/internal/delivery/
// served_files.zig). Until it says delete, the bytes stay where they are; a small object beside them says whether they're served, so
// changing back is one write.
//
//   PUT /v1/served/old-images/{name}      the first plyr.fm's https://images.plyr.fm/images/{name}.jpg, at every size
//
// FILES_NEED_A_YES decides about a file nobody ever said anything about:
//   off  it is served
//   log  it is served, and logged as one that wouldn't be
//   on   it isn't, and neither is an address that names no file here; logged too
// The first plyr.fm's pictures had no switch before, so a "no" about one counts only when it is on.
//
// Each decision carries its turn, a number that only goes up. One that arrives late, after a newer one, is refused.

const FILE = /^\/((?:audio|images)\/b[a-z2-7]{58}|media\/[a-f0-9]{64}\/[0-9a-f-]{36})(?:\/[^/]+)?$/;
const OLD = /^old\/[0-9a-zA-Z_-]{1,64}\.[0-9a-z]{2,5}$/;
const OLD_IMAGE = /^old-images\/[0-9a-zA-Z_-]{1,64}$/;
// at the bucket's root or in its folder, the picture or its small copy; resized ones are made from these
const OLD_IMAGE_ADDRESS = /^\/(?:images\/)?([0-9a-zA-Z_-]{1,70})\.[0-9a-zA-Z]{2,5}$/;
// the desktop app's installer and its updates, kept beside the first plyr.fm's pictures: nobody's file, always open
const DESKTOP_APP = /^\/desktop\/\d+\.\d+\.\d+\/plyr\.fm\.(?:dmg|app\.tar\.gz|AppImage)$/;
const DECISION = /^\/v1\/served(\/.+)$/;
const marker = (file: string) => `served/${file}`;

/** The file a public address names, or null for any other path. */
export const fileAt = (pathname: string): string | null => FILE.exec(pathname)?.[1] ?? null;

/** The file a decision is about, or null when `pathname` isn't one. */
export const decidedFile = (pathname: string): string | null => {
  const path = DECISION.exec(pathname)?.[1];
  if (path && (OLD.test(path.slice(1)) || OLD_IMAGE.test(path.slice(1)))) return path.slice(1);
  const file = path ? fileAt(path) : null;
  return file && path === `/${file}` ? file : null;
};

export type Rule = "off" | "log" | "on";
export const ruleOf = (env: { FILES_NEED_A_YES?: string }): Rule =>
  env.FILES_NEED_A_YES === "on" || env.FILES_NEED_A_YES === "log" ? env.FILES_NEED_A_YES : "off";

/** What the ingester said last about a file; null when it never said anything. */
export async function said(bucket: Pick<R2Bucket, "head">, file: string): Promise<"yes" | "no" | null> {
  const answer = (await bucket.head(marker(file)))?.customMetadata?.served;
  return answer === "yes" || answer === "no" ? answer : null;
}

/** `said`, giving a file nothing was said about a moment: the ingester may still be reading the record that names it. */
export async function settled(bucket: Pick<R2Bucket, "head">, file: string): Promise<"yes" | "no" | null> {
  for (let left = 2; ; left--) {
    const answer = await said(bucket, file);
    if (answer || !left) return answer;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

export const isServed = async (bucket: Pick<R2Bucket, "head">, file: string, rule: Rule = "off"): Promise<boolean> => {
  return rule === "on" ? await settled(bucket, file) === "yes" : await said(bucket, file) !== "no";
};

/** One line for each request refused for want of a yes, or that `on` would refuse. Never who asked: logs hold no addresses of listeners. */
export const noteRefusal = (rule: Rule, door: string, what: string) =>
  console.log(`${rule === "on" ? "refused" : "would refuse"} ${door} ${what.slice(0, 160)}`);

/** The file behind an address of the first plyr.fm's two buckets, or null when it names none. */
export function oldFileAt(url: string): string | null {
  const { host, pathname } = new URL(url);
  if (host === "images.plyr.fm") {
    const name = OLD_IMAGE_ADDRESS.exec(pathname)?.[1].replace(/_thumb$/, "");
    return name && OLD_IMAGE.test(`old-images/${name}`) ? `old-images/${name}` : null;
  }
  const file = pathname.startsWith("/audio/") ? `old${pathname.slice("/audio".length)}` : "";
  return OLD.test(file) ? file : null;
}

/**
 * `https://audio.plyr.fm/…` and `https://images.plyr.fm/…`: the first plyr.fm's buckets and their edge cache, behind
 * this worker's routes. Cloudflare makes and caches resized pictures itself and only comes here for the picture they are
 * made from, so when the rule is on that one is kept an hour, not a year.
 */
export async function oldFile(bucket: Pick<R2Bucket, "head">, request: Request, rule: Rule = "off", ctx?: Pick<ExecutionContext, "waitUntil">, origin: typeof fetch = fetch): Promise<Response> {
  const file = oldFileAt(request.url);
  const { host, pathname } = new URL(request.url);
  const image = host === "images.plyr.fm";
  if (image && DESKTOP_APP.test(pathname)) return origin(request);
  if (rule !== "on" && (image || !file)) {
    const response = await origin(request);
    if (rule === "log" && response.status < 400) ctx?.waitUntil((async () => {
      if (!file || await said(bucket, file) !== "yes") noteRefusal(rule, host, file ?? pathname);
    })().catch(error => console.warn(`could not ask about ${file}: ${error}`)));
    return response;
  }
  if (!file) {
    noteRefusal(rule, host, pathname);
    return refused();
  }
  // most of the catalog plays from here, often from the cache: a bucket that can't answer doesn't stop it
  const answer = said(bucket, file).catch(error => { console.warn(`could not ask about ${file}: ${error}`); return "yes" as const; });
  const response = await origin(request);
  const now = await answer;
  if (rule !== "off" && now === null && response.status < 400) noteRefusal(rule, host, file);
  if (rule === "on" ? now !== "yes" : now === "no") {
    void response.body?.cancel();
    return refused();
  }
  if (rule !== "on" || !image) return response;
  const brief = new Response(response.body, response);
  brief.headers.set("cache-control", "public, max-age=3600");
  return brief;
}

const refused = () => new Response("not found", { status: 404, headers: { "access-control-allow-origin": "*", "cache-control": "no-store" } });

/**
 * Deletes a file that isn't served. The marker stays, so it isn't served if it is ever stored again before the
 * ingester says so. The first plyr.fm's bucket is never written to from here.
 */
export async function remove(audio: Pick<R2Bucket, "head" | "put" | "list" | "delete">, images: Pick<R2Bucket, "list" | "delete">, file: string, asked: string | null): Promise<Response> {
  const turn = /^[1-9]\d{0,14}$/.test(asked ?? "") ? Number(asked) : 0;
  if (!turn) return new Response("turn required", { status: 400 });
  if (OLD.test(file) || OLD_IMAGE.test(file)) return new Response("not kept here", { status: 403 });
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
