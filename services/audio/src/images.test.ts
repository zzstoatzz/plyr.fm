import { expect, test } from "vitest";
import { cidDigestHex, pictureOf, routeImages, sniff } from "./images.ts";

const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const png: Uint8Array<ArrayBuffer> = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function cidFor(bytes: Uint8Array<ArrayBuffer>) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const raw = [0x01, 0x55, 0x12, 0x20, ...digest];
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let out = "b", buffer = 0, bits = 0;
  for (const byte of raw) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) { bits -= 5; out += alphabet[(buffer >> bits) & 31]; }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31];
  return out;
}

function bucket() {
  const objects = new Map<string, { bytes: ArrayBuffer; contentType?: string }>();
  const pictures = kept();
  return {
    objects,
    head: pictures.head,
    async get(key: string) {
      const object = objects.get(key);
      return object ? { body: new Response(object.bytes).body, size: object.bytes.byteLength, arrayBuffer: async () => object.bytes, httpMetadata: { contentType: object.contentType } } : null;
    },
    async put(key: string, value: ArrayBuffer, options: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }) {
      if (key.startsWith("pictures/")) return void await pictures.put(key, "", options);
      objects.set(key, { bytes: value, contentType: options.httpMetadata?.contentType });
    },
  };
}

function pdsServing(blob: Uint8Array<ArrayBuffer>, calls: string[] = []) {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url === `https://plc.directory/${did}`) return Response.json({ service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example/" }] });
    if (url.startsWith("https://pds.example/xrpc/com.atproto.sync.getBlob?")) return new Response(blob, { headers: { "content-type": "video/mp4" } });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

test("copies a verified cover off the PDS once, then serves it from R2", async () => {
  const cid = await cidFor(png);
  const env = { IMAGES: bucket() };
  const calls: string[] = [];
  const first = await routeImages(new Request(`https://w.example/images/${cid}?did=${did}`), env as never, pdsServing(png, calls));
  expect(first!.status).toBe(200);
  expect(first!.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await first!.arrayBuffer())).toEqual(png);
  expect(env.IMAGES.objects.has(`images/${cid}`)).toBe(true);

  const again = await routeImages(new Request(`https://w.example/images/${cid}?did=${did}`), env as never, pdsServing(png, calls));
  expect(again!.status).toBe(200);
  expect(calls.filter(url => url.includes("getBlob")).length).toBe(1);
});

test("keeps and serves only the picture, and sizes it from that", async () => {
  const chunk = (type: string, ...data: number[]) => [0, 0, 0, data.length, ...new TextEncoder().encode(type), ...data, 0, 0, 0, 0];
  const file = (...extra: number[]) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunk("IHDR", 0, 0, 0, 1), ...extra, ...chunk("IDAT", 7), ...chunk("IEND")]);
  const picture = file(), uploaded = file(...chunk("tEXt", 1, 2, 3));
  const cid = await cidFor(uploaded);
  const resized: Uint8Array[] = [];
  const IMAGES_API = {
    input: (stream: ReadableStream) => ({ transform: () => ({ output: async () => {
      resized.push(new Uint8Array(await new Response(stream).arrayBuffer()));
      return { response: () => new Response("webp") };
    } }) }),
  };
  const env = { IMAGES: bucket(), IMAGES_API };
  await routeImages(new Request(`https://w.example/images/${cid}?did=${did}&w=320`), env as never, pdsServing(uploaded));
  const full = await routeImages(new Request(`https://w.example/images/${cid}?did=${did}`), env as never, pdsServing(uploaded));
  expect(resized).toEqual([picture]);
  expect(new Uint8Array(await full!.arrayBuffer())).toEqual(picture);
  expect(new Uint8Array(env.IMAGES.objects.get(`images/${cid}`)!.bytes)).toEqual(picture);
});

test("follows a PDS getBlob redirect to its blob store (Bluesky hosts answer 307)", async () => {
  const cid = await cidFor(png);
  const env = { IMAGES: bucket() };
  const presigned = "https://blobs.r2.example/blocks/x?X-Amz-Expires=60";
  const redirects: (RequestRedirect | undefined)[] = [];
  const get = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `https://plc.directory/${did}`) return Response.json({ service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example" }] });
    if (url.startsWith("https://pds.example/xrpc/com.atproto.sync.getBlob?")) {
      redirects.push(init?.redirect);
      return new Response(null, { status: 307, headers: { location: presigned } });
    }
    if (url === presigned) return new Response(png, { headers: { "content-type": "image/png" } });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const response = await routeImages(new Request(`https://w.example/images/${cid}?did=${did}`), env as never, get);
  expect(response!.status).toBe(200);
  expect(new Uint8Array(await response!.arrayBuffer())).toEqual(png);
  expect(env.IMAGES.objects.has(`images/${cid}`)).toBe(true);
  expect(redirects).toEqual(["manual"]);
});

test("won't follow a getBlob redirect off https, or redirect loops", async () => {
  const cid = await cidFor(png);
  for (const location of ["http://blobs.example/x", "https://pds.example/xrpc/com.atproto.sync.getBlob?loop=1"]) {
    const env = { IMAGES: bucket() };
    const get = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `https://plc.directory/${did}`) return Response.json({ service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example" }] });
      if (url.startsWith("https://pds.example/")) return new Response(null, { status: 307, headers: { location } });
      return new Response(png);
    }) as typeof fetch;
    const response = await routeImages(new Request(`https://w.example/images/${cid}?did=${did}`), env as never, get);
    expect(response!.status).toBe(404);
    expect(env.IMAGES.objects.size).toBe(0);
  }
});

test("refuses bytes that don't hash to the CID", async () => {
  const cid = await cidFor(png);
  const env = { IMAGES: bucket() };
  const tampered: Uint8Array<ArrayBuffer> = new Uint8Array([...png.slice(0, -1), 9]);
  const response = await routeImages(new Request(`https://w.example/images/${cid}?did=${did}`), env as never, pdsServing(tampered));
  expect(response!.status).toBe(404);
  expect(env.IMAGES.objects.size).toBe(0);
});

test("stores each sized variant once and falls back to the original without the Images binding", async () => {
  const cid = await cidFor(png);
  const made: number[] = [];
  const IMAGES_API = {
    input: () => ({
      transform: ({ width }: { width: number }) => ({
        output: async () => { made.push(width); return { response: () => new Response("webp-bytes") }; },
      }),
    }),
  };
  const env = { IMAGES: bucket(), IMAGES_API };
  for (let i = 0; i < 2; i++) {
    const response = await routeImages(new Request(`https://w.example/images/${cid}?did=${did}&w=320`), env as never, pdsServing(png));
    expect(response!.headers.get("content-type")).toBe("image/webp");
    expect(await response!.text()).toBe("webp-bytes");
  }
  expect(made).toEqual([320]);

  const plain = { IMAGES: env.IMAGES };
  const fallback = await routeImages(new Request(`https://w.example/images/${cid}?w=640`), plain as never, pdsServing(png));
  expect(fallback!.headers.get("content-type")).toBe("image/png");
  expect(fallback!.headers.get("cache-control")).toBe("no-store");
  expect(fallback!.headers.get("cache-tag")).toBe(cid);
});

test("rejects odd widths and DIDs, and ignores other paths", async () => {
  const cid = await cidFor(png);
  const env = { IMAGES: bucket() };
  expect((await routeImages(new Request(`https://w.example/images/${cid}?w=333`), env as never))!.status).toBe(400);
  expect((await routeImages(new Request(`https://w.example/images/${cid}?did=did:key:x`), env as never))!.status).toBe(400);
  expect((await routeImages(new Request(`https://w.example/images/${cid}`), env as never))!.status).toBe(404);
  expect(await routeImages(new Request(`https://w.example/audio/${cid}`), env as never)).toBe(null);
});

test("sniffs the accepted cover types and decodes raw CIDs", async () => {
  expect(sniff(png)).toBe("image/png");
  expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
  expect(sniff(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]))).toBe(null);
  const cid = await cidFor(png);
  expect(cidDigestHex(cid)?.length).toBe(64);
  expect(cidDigestHex("bafyreibad")).toBe(null);
});

test("a stored variant is served without reading the original", async () => {
  const cid = await cidFor(png);
  const env = { IMAGES: bucket() };
  env.IMAGES.objects.set(`images/${cid}`, { bytes: png.buffer, contentType: "image/png" });
  env.IMAGES.objects.set(`images/${cid}/w96`, { bytes: new TextEncoder().encode("small").buffer as ArrayBuffer, contentType: "image/webp" });
  const read: string[] = [];
  const get = env.IMAGES.get.bind(env.IMAGES);
  env.IMAGES.get = async (key: string) => { read.push(key); return get(key); };
  const response = await routeImages(new Request(`https://w.example/images/${cid}?did=${did}&w=96`), env as never);
  expect(await response!.text()).toBe("small");
  expect(response!.headers.get("content-length")).toBe("5");
  expect(read).toEqual([`images/${cid}/w96`]);
});

test("errors are never cached, covers are immutable", async () => {
  const cid = await cidFor(png);
  const env = { IMAGES: bucket() };
  expect((await routeImages(new Request(`https://w.example/images/${cid}`), env as never))!.headers.get("cache-control")).toBe("no-store");
  env.IMAGES.objects.set(`images/${cid}`, { bytes: png.buffer, contentType: "image/png" });
  const head = await routeImages(new Request(`https://w.example/images/${cid}`, { method: "HEAD" }), env as never);
  expect(head!.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(head!.headers.get("content-length")).toBe(String(png.byteLength));
});

// a PDS that dropped the stale avatar blob and serves only the profile's current one
function pdsWithAvatar(current: string, blob: Uint8Array<ArrayBuffer>) {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `https://plc.directory/${did}`) return Response.json({ service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example/" }] });
    if (url.startsWith("https://pds.example/xrpc/com.atproto.repo.getRecord?") && url.includes("app.bsky.actor.profile"))
      return Response.json({ value: { avatar: { $type: "blob", ref: { $link: current }, mimeType: "image/png", size: blob.byteLength } } });
    if (url === `https://pds.example/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid: current })}`) return new Response(blob);
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

test("a stale avatar loads as the owner's current avatar, sized and briefly cached", async () => {
  const current = await cidFor(png);
  const stale = await cidFor(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9]));
  const IMAGES_API = { input: () => ({ transform: () => ({ output: async () => ({ response: () => new Response("webp-bytes") }) }) }) };
  const env = { IMAGES: bucket(), IMAGES_API };
  const response = await routeImages(new Request(`https://w.example/images/${stale}?did=${did}&avatar=1&w=192`), env as never, pdsWithAvatar(current, png));
  expect(response!.status).toBe(200);
  expect(await response!.text()).toBe("webp-bytes");
  expect(response!.headers.get("cache-control")).toBe("public, max-age=3600");
  expect(response!.headers.get("cache-tag")).toBe(`${stale},${current}`);
  // kept under the current avatar's own CID, never under the stale one
  expect(env.IMAGES.objects.has(`images/${current}/w192`)).toBe(true);
  expect(env.IMAGES.objects.has(`images/${stale}/w192`)).toBe(false);

  // a cover (no avatar=1) that's gone stays gone
  const cover = await routeImages(new Request(`https://w.example/images/${stale}?did=${did}&w=192`), env as never, pdsWithAvatar(current, png));
  expect(cover!.status).toBe(404);
});

test("a stale avatar whose owner has none now, or the same CID, is not found", async () => {
  const stale = await cidFor(png);
  const env = { IMAGES: bucket() };
  const none = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `https://plc.directory/${did}`) return Response.json({ service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example/" }] });
    if (url.includes("getRecord")) return Response.json({ value: {} });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  expect((await routeImages(new Request(`https://w.example/images/${stale}?did=${did}&avatar=1&w=192`), env as never, none))!.status).toBe(404);
  const same = await routeImages(new Request(`https://w.example/images/${stale}?did=${did}&avatar=1&w=192`), env as never, pdsWithAvatar(stale, new Uint8Array([1])));
  expect(same!.status).toBe(404);
});

/** A PDS whose profile names `cid`, holding the files in `blobs`. */
function profilePds(state: { cid: string | null; blobs: Record<string, Uint8Array<ArrayBuffer>>; down?: boolean }, calls: string[] = []) {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    if (url.host === "plc.directory") return Response.json({ service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example/" }] });
    if (state.down) return new Response(null, { status: 502 });
    if (url.pathname.endsWith("getRecord")) return state.cid ? Response.json({ value: { avatar: { ref: { $link: state.cid } } } })
      : Response.json({ error: "RecordNotFound" }, { status: 400 });
    const blob = state.blobs[url.searchParams.get("cid") ?? ""];
    return blob ? new Response(blob) : new Response(null, { status: 404 });
  }) as typeof fetch;
}

function kept() {
  const objects = new Map<string, Record<string, string>>();
  return {
    head: async (key: string) => objects.has(key) ? { customMetadata: objects.get(key) } : null,
    put: async (key: string, _: string, options: { customMetadata: Record<string, string> }) => { objects.set(key, options.customMetadata); },
  } as never as Pick<R2Bucket, "head" | "put">;
}

test("someone's picture is what their own server names and has, asked once a day", async () => {
  const other = new Uint8Array([...png, 9]);
  const [mine, next] = [await cidFor(png), await cidFor(other)];
  const state = { cid: mine as string | null, blobs: { [mine]: png } as Record<string, Uint8Array<ArrayBuffer>>, down: false };
  const calls: string[] = [];
  const get = profilePds(state, calls);
  const bucket = kept();
  const day = 86_400_000;
  expect(await pictureOf(bucket, did, mine, get, 1000)).toBe(mine);
  const asked = calls.length;
  expect(await pictureOf(bucket, did, mine, get, 2000)).toBe(mine);
  expect(calls.length).toBe(asked);
  // their server is down a day later: the last answer stands
  state.down = true;
  expect(await pictureOf(bucket, did, mine, get, 2 * day)).toBe(mine);
  state.down = false;
  // changed: the old one is no longer theirs
  state.cid = next;
  // named, but their server doesn't have it: naming a file doesn't open our copy of it
  expect(await pictureOf(bucket, did, next, get, 2 * day)).toBe(mine);
  state.blobs[next] = other;
  expect(await pictureOf(bucket, did, next, get, 2 * day)).toBe(next);
  expect(await pictureOf(bucket, did, mine, get, 2 * day + 1000)).toBe(next);
  state.cid = null;
  expect(await pictureOf(bucket, did, next, get, 4 * day)).toBe(null);
  expect(await pictureOf(bucket, "did:key:x", next, get, 4 * day)).toBe(null);
});

test("a picture that is only a profile's is kept a day, and a replaced one gives way to theirs now", async () => {
  const other = new Uint8Array([...png, 9]);
  const [old, now] = [await cidFor(png), await cidFor(other)];
  const store = bucket();
  const env = { IMAGES: store };
  const get = profilePds({ cid: now, blobs: { [old]: png, [now]: other } });
  const see = (cid: string, standing: "picture" | "replaced") =>
    routeImages(new Request(`https://w.example/images/${cid}?did=${did}&avatar=1`), env as never, get, standing);
  const shown = await see(now, "picture");
  expect(new Uint8Array(await shown!.arrayBuffer())).toEqual(other);
  expect(shown!.headers.get("cache-control")).toBe("public, max-age=86400");
  store.objects.set(`images/${old}`, { bytes: png.buffer, contentType: "image/png" });
  const replaced = await see(old, "replaced");
  expect(new Uint8Array(await replaced!.arrayBuffer())).toEqual(other);
  expect(replaced!.headers.get("cache-control")).toBe("public, max-age=3600");
});
