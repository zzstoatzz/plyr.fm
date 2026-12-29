import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, test } from "vitest";
// @ts-expect-error index.js has no types
import worker, { Images } from "./index.js";
import { oldFile } from "./served.ts";
import type { UploadEnv } from "./upload-worker.ts";
import type { UploadSession } from "./upload-session.ts";

const { AUDIO, UPLOADS } = env as unknown as UploadEnv;
const { IMAGES } = env as unknown as { IMAGES: R2Bucket };
const token = "mirror-upload-token-0000000000000000000000";
const owner = "a".repeat(64);
const upload = "12345678-1234-4123-8123-123456789abc";
let files = 0;

/** The covers' entrypoint with a cache that can be looked into and broken; Workers' own isn't there in tests. */
const purged: string[] = [];
let purges = true;
const later: Promise<unknown>[] = [];
const context = { waitUntil: (work: Promise<unknown>) => { later.push(work); }, exports: {} as { Images?: unknown } };
const covers = new Images({
  ...context,
  cache: { purge: async ({ tags }: { tags: string[] }) => { if (purges) purged.push(...tags); return { success: purges, errors: [] }; } },
}, env);
context.exports.Images = () => covers;

const ask = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`https://media.example/${path}`, init), { ...env, UPLOAD_TOKEN: token }, context) as Promise<Response>;
const say = (file: string, served: boolean, turn: number, bearer = token) =>
  ask(`v1/served/${file}`, { method: "PUT", body: JSON.stringify({ served, turn }), headers: { authorization: `Bearer ${bearer}` } });
async function status(path: string, init?: RequestInit) {
  const response = await ask(path, init);
  await response.arrayBuffer();
  return response.status;
}
async function stored() {
  const file = `audio/b${String.fromCharCode(97 + files++).repeat(58)}`;
  await AUDIO.put(file, "0123456789", { httpMetadata: { contentType: "audio/mpeg" }, customMetadata: { sniffed: "audio/mpeg" } });
  return file;
}

test("a file stops being served in every way it's read, keeps its bytes, and comes back", async () => {
  const file = await stored();
  const reads: [string, RequestInit?][] = [[file], [`${file}?stream`], [file, { method: "HEAD" }], [file, { headers: { range: "bytes=2-4" } }]];
  for (const [path, init] of reads) expect(await status(path, init)).toBeLessThan(300);

  expect((await say(file, false, 1)).status).toBe(200);
  for (const [path, init] of reads) expect(await status(path, init)).toBe(404);
  expect((await ask(file)).headers.get("cache-control")).toBe("no-store");
  expect(await (await AUDIO.get(file))!.text()).toBe("0123456789");

  expect((await say(file, true, 2)).status).toBe(200);
  expect(await (await ask(file)).text()).toBe("0123456789");
});

test("stopping one file leaves the others alone", async () => {
  const [one, other] = [await stored(), await stored()];
  await say(one, false, 1);
  expect(await status(other)).toBe(200);
});

test("a decision that arrives after a newer one is refused, and the same one twice is fine", async () => {
  const file = await stored();
  expect((await say(file, true, 8)).status).toBe(200);
  expect((await say(file, false, 7)).status).toBe(409);
  expect(await status(file)).toBe(200);
  expect((await say(file, false, 9)).status).toBe(200);
  expect((await say(file, false, 9)).status).toBe(200);
  expect(await status(file)).toBe(404);
});

test("of decisions made at once, the newest stands", async () => {
  const file = await stored();
  await Promise.all([3, 1, 4, 2].map(turn => say(file, turn % 2 === 1, turn)));
  expect(await status(file)).toBe(404);
});

test("a large upload's playback, original and manifest go together", async () => {
  const file = `media/${owner}/${upload}`;
  const key = `uploads/${owner}/${upload}`;
  await AUDIO.put(key, "0123456789");
  await runInDurableObject(UPLOADS.get(UPLOADS.idFromName(owner)), async (_, state) => {
    await state.storage.put(`session:${upload}`, { uploadId: upload, key, state: "published", contentType: "audio/mpeg", fileType: "mp3", sizeBytes: 10, audioUrl: `https://media.example/${file}`, parts: {} } as unknown as UploadSession);
  });
  const copies = [file, `${file}/original`, `${file}/manifest`, `${file}?download=1`];
  for (const path of copies) expect(await status(path)).toBe(200);
  await say(file, false, 1);
  for (const path of copies) expect(await status(path)).toBe(404);
  await say(file, true, 2);
  for (const path of copies) expect(await status(path)).toBe(200);
});

test("only the ingester decides, and only about files served here", async () => {
  const file = await stored();
  expect((await say(file, false, 1, "someone-else")).status).toBe(401);
  expect((await ask(`v1/served/${file}`)).status).toBe(405);
  for (const path of ["v1/served/uploads/x", `v1/served/media/${owner}/${upload}/original`, "v1/served/legacy-gated/x/y"])
    expect(await status(path, { method: "PUT", body: "{}", headers: { authorization: `Bearer ${token}` } })).toBe(404);
  for (const body of ["", "{}", '{"served":false}', '{"served":"no","turn":1}', '{"served":false,"turn":0}'])
    expect(await status(`v1/served/${file}`, { method: "PUT", body, headers: { authorization: `Bearer ${token}` } })).toBe(400);
  expect(await status(file)).toBe(200);
});

test("the first plyr.fm's files stop and start the same way, and the bucket behind them answers for the rest", async () => {
  const file = "old/0123456789abcdef.mp3";
  const passed: string[] = [];
  const origin = (async (request: Request) => { passed.push(request.headers.get("range") ?? "whole"); return new Response("song", { status: 206 }); }) as typeof fetch;
  const play = (bucket: Pick<R2Bucket, "head"> = AUDIO, name = "0123456789abcdef.mp3") =>
    oldFile(bucket, new Request(`https://audio.plyr.fm/audio/${name}`, { headers: { range: "bytes=0-3" } }), origin);
  expect((await play()).status).toBe(206);
  expect((await say(file, false, 1)).status).toBe(200);
  expect((await play()).status).toBe(404);
  expect((await play(AUDIO, "fedcba9876543210.mp3")).status).toBe(206);
  expect((await say(file, true, 2)).status).toBe(200);
  expect(await (await play()).text()).toBe("song");
  expect(new Set(passed)).toEqual(new Set(["bytes=0-3"]));

  // a bucket that can't answer doesn't stop the old catalog
  expect((await play({ head: async () => { throw new Error("down"); } })).status).toBe(206);
});

test("a cover stops at every size once its cached copies are gone, and comes back", async () => {
  const cid = `b${"c".repeat(58)}`;
  const { IMAGES } = env as unknown as { IMAGES: R2Bucket };
  await IMAGES.put(`images/${cid}`, "original");
  await IMAGES.put(`images/${cid}/w96`, "small");
  const reads = [`images/${cid}`, `images/${cid}?w=96`, `images/${cid}?did=did:web:a.example&avatar=1&w=96`];
  for (const path of reads) expect(await status(path)).toBe(200);

  purges = false;
  expect((await say(`images/${cid}`, false, 1)).status).toBe(503);
  purges = true;
  expect((await say(`images/${cid}`, false, 2)).status).toBe(200);
  expect(purged).toEqual([cid]);
  for (const path of reads) expect(await status(path)).toBe(404);
  expect((await ask(reads[0])).headers.get("cache-control")).toBe("no-store");

  expect((await say(`images/${cid}`, true, 3)).status).toBe(200);
  for (const path of reads) expect(await status(path)).toBe(200);
});

const erase = (file: string, turn: number | string, bearer = token) =>
  ask(`v1/served/${file}?turn=${turn}`, { method: "DELETE", headers: { authorization: `Bearer ${bearer}` } });

test("a file is deleted only once it isn't served, and only by the newest decision", async () => {
  const [file, other] = [await stored(), await stored()];
  expect((await erase(file, 5)).status).toBe(409);
  await say(file, false, 5);
  expect((await erase(file, 6, "wrong")).status).toBe(401);
  expect((await erase(file, "x")).status).toBe(400);
  expect((await erase(file, 4)).status).toBe(409);
  expect(await AUDIO.head(file)).not.toBeNull();

  expect(await (await erase(file, 6)).text()).toBe("gone");
  expect((await erase(file, 6)).status).toBe(200);
  expect(await AUDIO.head(file)).toBeNull();
  expect(await status(other)).toBe(200);

  // stored again: not served until the ingester says so
  await AUDIO.put(file, "0123456789", { httpMetadata: { contentType: "audio/mpeg" }, customMetadata: { sniffed: "audio/mpeg" } });
  expect(await status(file)).toBe(404);
  await say(file, true, 7);
  expect(await status(file)).toBe(200);
  expect((await erase(file, 8)).status).toBe(409);
});

test("an upload goes with every copy of it, a cover with every size, and nothing beside them", async () => {
  const mine = "22345678-1234-4123-8123-123456789abc", next = "22345678-1234-4123-8123-123456789abd";
  const cover = `images/b${"q".repeat(58)}`, beside = `images/b${"r".repeat(58)}`;
  const gone = [`uploads/${owner}/${mine}`, `processing/${owner}/${mine}/1`, `processing/${owner}/${mine}/2`];
  const stays = [`uploads/${owner}/${next}`, `processing/${owner}/${next}/1`];
  for (const key of [...gone, ...stays]) await AUDIO.put(key, "x");
  for (const key of [cover, `${cover}/w96`, `${cover}/w1280`, beside, `${beside}/w96`]) await IMAGES.put(key, "x");
  for (const file of [`media/${owner}/${mine}`, cover]) {
    await say(file, false, 1);
    expect(await (await erase(file, 2)).text()).toBe("gone");
  }
  for (const key of gone) expect(await AUDIO.head(key)).toBeNull();
  for (const key of stays) expect(await AUDIO.head(key)).not.toBeNull();
  expect((await IMAGES.list({ prefix: "images/b" })).objects.map(object => object.key).filter(key => /[qr]{58}/.test(key))).toEqual([beside, `${beside}/w96`]);
});

test("the first plyr.fm's files are never deleted from here", async () => {
  await say("old/0123456789abcdef.mp3", false, 1);
  expect((await erase("old/0123456789abcdef.mp3", 2)).status).toBe(403);
});
