import { env } from "cloudflare:workers";
import { expect, test } from "vitest";
import worker from "./index.js";
import { requestedSpan, tagEnd } from "./stream-start.ts";

const etag = (response) => response.headers.get("etag") ?? "";

/** An mp3 as uploaded: an ID3 tag of `tag` bytes, then `sound`. */
function mp3(tag, sound) {
  const bytes = new Uint8Array(10 + tag + sound.length);
  bytes.set([0x49, 0x44, 0x33, 3, 0, 0, tag >> 21 & 127, tag >> 14 & 127, tag >> 7 & 127, tag & 127]);
  bytes.set(sound, 10 + tag);
  return bytes;
}

const sound = new Uint8Array(1000).map((_, i) => i % 251);
sound.set([0xff, 0xfb, 0x90, 0x00]);
let made = 0;

async function stored(bytes) {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  const cid = "b" + "a".repeat(57) + letters[made++];
  await env.AUDIO.put(`audio/${cid}`, bytes, { httpMetadata: { contentType: "audio/mpeg" }, customMetadata: { sniffed: "audio/mpeg" } });
  await env.AUDIO.put(`served/audio/${cid}`, "1 yes", { customMetadata: { served: "yes", turn: "1" } });
  return (query, init) => worker.fetch(new Request(`https://media.example/audio/${cid}${query}`, init), env, { waitUntil() {} });
}
const bytes = async (response) => new Uint8Array(await response.arrayBuffer());

test("a stream starts at the sound, and the plain address keeps the artist's bytes", async () => {
  const file = mp3(150_000, sound);
  const get = await stored(file);
  const stream = await get("?stream");
  expect(stream.status).toBe(200);
  expect(stream.headers.get("content-length")).toBe("1000");
  expect(stream.headers.get("content-type")).toBe("audio/mpeg");
  expect(await bytes(stream)).toEqual(sound);
  const plain = await get("");
  expect(await bytes(plain)).toEqual(file);
  expect(etag(stream)).not.toBe(etag(plain));
});

test("ranges count from the sound", async () => {
  const get = await stored(mp3(150_000, sound));
  for (const [range, from, to] of [["bytes=0-", 0, 999], ["bytes=0-1", 0, 1], ["bytes=400-499", 400, 499], ["bytes=-10", 990, 999], ["bytes=900-5000", 900, 999]]) {
    const part = await get("?stream", { headers: { range } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes ${from}-${to}/1000`);
    expect(part.headers.get("content-length")).toBe(String(to - from + 1));
    expect(await bytes(part)).toEqual(sound.slice(from, to + 1));
  }
  const past = await get("?stream", { headers: { range: "bytes=1000-" } });
  expect(past.status).toBe(416);
  expect(past.headers.get("content-range")).toBe("bytes */1000");
});

test("conditional requests go by the stream's own etag", async () => {
  const get = await stored(mp3(150_000, sound));
  const tag = etag(await get("?stream", { method: "HEAD" }));
  expect((await get("?stream", { headers: { "if-none-match": tag } })).status).toBe(304);
  expect((await get("?stream", { headers: { range: "bytes=5-9", "if-range": tag } })).status).toBe(206);
  const whole = await get("?stream", { headers: { range: "bytes=5-9", "if-range": etag(await get("", { method: "HEAD" })) } });
  expect(whole.status).toBe(200);
  expect(await bytes(whole)).toEqual(sound);
});

test("a file without a picture, or whose tag lies about its length, is served whole", async () => {
  for (const file of [sound, mp3(200, sound), mp3(150_000, sound.slice(4))]) {
    const get = await stored(file);
    const stream = await get("?stream");
    expect(await bytes(stream)).toEqual(file);
    expect(etag(stream)).toBe(etag(await get("", { method: "HEAD" })));
  }
  const short = mp3(150_000, sound);
  expect(await bytes(await (await stored(short.slice(0, 100_000)))("?stream"))).toEqual(short.slice(0, 100_000));
});

test("tag and range parsing", () => {
  expect(tagEnd(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0x10, 0, 0, 2, 1]))).toBe(10 + 257 + 10);
  expect(tagEnd(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0x80, 1]))).toBe(0);
  expect(requestedSpan(null, 10)).toBe(undefined);
  expect(requestedSpan("bytes=5-2", 10)).toBe(undefined);
  expect(requestedSpan("bytes=0-1,4-5", 10)).toBe(undefined);
  expect(requestedSpan("bytes=-0", 10)).toBe(null);
});
