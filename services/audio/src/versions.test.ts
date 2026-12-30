import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
// @ts-expect-error the worker's entry is plain JavaScript
import worker from "./index.js";
import { ownerHash } from "./upload-capability.ts";
import { routeUpload } from "./upload-worker.ts";
import type { UploadEnv } from "./upload-worker.ts";

const secret = "test-upload-capability-secret-000000000000";
const site = "https://media.plyr.fm";
const all = { ...env, UPLOAD_TOKEN: "mirror-token", FILES_NEED_A_YES: "on" } as unknown as UploadEnv & { OLD_AUDIO: R2Bucket };
const ctx = { waitUntil() {}, exports: {} };
const ask = (path: string, init: RequestInit = {}): Promise<Response> => worker.fetch(new Request(site + path, init), all, ctx);
const mirror = { authorization: "Bearer mirror-token" };

async function sign(value: object, key = secret) {
  const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const payload = encode(new TextEncoder().encode(JSON.stringify(value)));
  const hmac = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${payload}.${encode(new Uint8Array(await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(payload))))}`;
}
const claim = (file: string, over: object = {}) => ({ version: 2, purpose: "track-version", file, expiresAt: Date.now() + 6 * 3600_000, ...over });
const door = async (file: string, over?: object, key?: string) => `/v1/versions/${await sign(claim(file, over), key)}`;

async function closed(file: string) {
  expect((await ask(`/v1/served/${file}`, { method: "PUT", headers: mirror, body: JSON.stringify({ served: false, turn: 1 }) })).status).toBe(200);
}

const blob = `audio/b${"a".repeat(58)}`;

test("a replaced file is closed to everyone and opens for its artist's address", async () => {
  await env.AUDIO.put(blob, "0123456789", { httpMetadata: { contentType: "audio/mpeg" } });
  await closed(blob);
  expect((await ask(`/${blob}`)).status).toBe(404);
  const address = await door(blob);
  const whole = await ask(address);
  expect(whole.status).toBe(200);
  expect(whole.headers.get("cache-control")).toBe("private, no-store");
  expect(whole.headers.get("access-control-allow-origin")).toBe("*");
  expect(await whole.text()).toBe("0123456789");
  const part = await ask(address, { headers: { range: "bytes=2-4" } });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
  expect(await part.text()).toBe("234");
  expect((await ask(address, { method: "HEAD" })).headers.get("content-length")).toBe("10");
  // hearing it opened nothing
  expect((await ask(`/${blob}`)).status).toBe(404);
});

test("no other address opens it", async () => {
  await env.AUDIO.put(blob, "0123456789", { httpMetadata: { contentType: "audio/mpeg" } });
  for (const path of [
    await door(blob, { expiresAt: Date.now() - 1 }),
    await door(blob, { expiresAt: Date.now() + 48 * 3600_000 }),
    await door(blob, { purpose: "legacy-gated" }),
    await door(blob, { version: 1 }),
    await door(blob, {}, "another-secret-that-is-long-enough-0000000"),
    await door("legacy-gated/did:plc:a/x"),
    await door("served/" + blob),
    await door(`${blob}/../x`),
    "/v1/versions/", "/v1/versions/x.y",
  ]) expect((await ask(path)).status).toBe(403);
  expect((await ask(await door(blob), { method: "PUT", body: "x" })).status).toBe(405);
});

test("an upload plays, and hands over its original", async () => {
  const owner = `did:plc:${"v".repeat(24)}`, uploadId = crypto.randomUUID(), hash = await ownerHash(owner);
  const bearer = await sign({ version: 1, owner, uploadId, recordUri: `at://${owner}/fm.plyr.track/network-verified`, sizeBytes: 10, contentType: "audio/mpeg", fileType: "mp3", visibility: "public", downloadPolicy: "open", expiresAt: Date.now() + 300_000 });
  for (const [method, suffix, body] of [["POST", ""], ["PUT", "/parts/1", "0123456789"], ["POST", "/finish"], ["POST", "/activate"]])
    expect((await routeUpload(new Request(`${site}/v1/uploads/${hash}/${uploadId}${suffix}`, { method, body, headers: { authorization: `Bearer ${bearer}` } }), all))?.status).toBe(200);
  const file = `media/${hash}/${uploadId}`;
  await closed(file);
  for (const suffix of ["", "/original", "/manifest"]) expect((await ask(`/${file}${suffix}`)).status).toBe(404);
  const address = await door(file);
  expect(await (await ask(address)).text()).toBe("0123456789");
  const original = await ask(`${address}?original`);
  expect(original.headers.get("content-disposition")).toContain("original.mp3");
  expect(await original.text()).toBe("0123456789");
  expect(await (await ask(`/v1/served/${file}`, { headers: mirror })).json()).toMatchObject({ sizeBytes: 10, contentType: "audio/mpeg" });
});

test("the first plyr.fm's audio opens from its own bucket", async () => {
  await all.OLD_AUDIO.put("audio/0123456789abcdef.mp3", "0123456789", { httpMetadata: { contentType: "audio/mpeg" } });
  const address = await door("old/0123456789abcdef.mp3");
  const whole = await ask(address);
  expect(whole.headers.get("content-type")).toBe("audio/mpeg");
  expect(await whole.text()).toBe("0123456789");
  for (const [range, said, bytes] of [["bytes=0-1", "0-1", "01"], ["bytes=7-", "7-9", "789"], ["bytes=-2", "8-9", "89"]]) {
    const part = await ask(address, { headers: { range } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes ${said}/10`);
    expect(await part.text()).toBe(bytes);
  }
  const head = await ask(address, { method: "HEAD" });
  expect(head.headers.get("content-length")).toBe("10");
  expect((await ask(await door("old/gone.mp3"))).status).toBe(404);
});

test("only the ingester measures", async () => {
  await env.AUDIO.put(blob, "0123456789", { httpMetadata: { contentType: "audio/mpeg" } });
  expect((await ask(`/v1/served/${blob}`)).status).toBe(401);
  const answer = await ask(`/v1/served/${blob}`, { headers: mirror });
  expect(await answer.json()).toEqual({ sizeBytes: 10, contentType: "audio/mpeg", storedAt: expect.any(Number) });
  expect((await ask(`/v1/served/audio/b${"c".repeat(58)}`, { headers: mirror })).status).toBe(404);
  expect((await ask(`/v1/served/images/b${"c".repeat(58)}`, { headers: mirror })).status).toBe(400);
});
