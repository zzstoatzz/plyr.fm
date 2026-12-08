import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import { ownerHash } from "./upload-capability.ts";
import { legacyKey, routeLegacyGated, type LegacyClaim } from "./legacy-gated.ts";

const secret = "test-upload-capability-secret-000000000000";
const origin = "https://next.plyr.fm";
const testEnv = () => ({ AUDIO: env.AUDIO, UPLOAD_CAPABILITY_SECRET: secret, UPLOAD_ALLOWED_ORIGINS: origin });
async function token(value: object) {
  const payload = btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  return `${payload}.${btoa(String.fromCharCode(...signature)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
}
const owner = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const claim = (over: Partial<LegacyClaim> = {}): LegacyClaim => ({ version: 2, purpose: "legacy-gated", owner, recordUri: `at://${owner}/fm.plyr.track/3mold`, expiresAt: Date.now() + 300000, ...over });
const get = async (value: object, rkey = "3mold", hashOf = owner) => routeLegacyGated(new Request(`https://audio.example/v1/legacy-gated/${await ownerHash(hashOf)}/${rkey}`,
  { headers: { authorization: `Bearer ${await token(value)}`, origin } }), testEnv());

test("the artist reads their own old gated audio", async () => {
  await env.AUDIO.put(legacyKey(owner, "3mold"), new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "audio/mpeg" } });
  const response = await get(claim());
  expect(response?.status).toBe(200);
  expect(response?.headers.get("content-type")).toBe("audio/mpeg");
  expect(response?.headers.get("cache-control")).toBe("private, no-store");
  expect(new Uint8Array(await response!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
});

test("nobody else, no other track, and no upload capability reads it", async () => {
  await env.AUDIO.put(legacyKey(owner, "3mold"), new Uint8Array([1]));
  const other = "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb";
  expect((await get(claim(), "3mold", other))?.status).toBe(403);
  expect((await get(claim(), "3mother"))?.status).toBe(403);
  expect((await get(claim({ expiresAt: Date.now() - 1 })))?.status).toBe(403);
  expect((await get({ ...claim(), version: 1, purpose: undefined }))?.status).toBe(403);
  expect((await get(claim({ owner: other, recordUri: `at://${other}/fm.plyr.track/3mold` }), "3mold", other))?.status).toBe(404);
});

test("the public audio paths never reach it", async () => {
  expect(await routeLegacyGated(new Request(`https://audio.example/${legacyKey(owner, "3mold")}`), testEnv())).toBeNull();
});
