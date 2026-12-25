import { expect, test } from "vitest";
import { routeAppIcons } from "./app-icons.ts";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const small = new Uint8Array([7, 7, 7]);

function setup(brand: unknown, { status = 200, age = 0 } = {}) {
  const objects = new Map<string, { bytes: ArrayBuffer; uploaded: Date }>();
  const calls: string[] = [];
  const later: Promise<unknown>[] = [];
  const env = {
    IMAGES: {
      get: async (key: string) => { const object = objects.get(key); return object ? { uploaded: object.uploaded, arrayBuffer: async () => object.bytes } : null; },
      put: async (key: string, bytes: ArrayBuffer) => { objects.set(key, { bytes, uploaded: new Date(Date.now() - age) }); },
    },
    IMAGES_API: { input: () => ({ transform: () => ({ output: async () => ({ response: () => new Response(small) }) }) }) },
  };
  const get = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    if (String(input).startsWith("https://brand.waow.tech/")) return Response.json({ brands: [brand] }, { status });
    return new Response(png);
  }) as typeof fetch;
  const ask = (path: string, method = "GET") => routeAppIcons(new Request(`https://w.example${path}`, { method }), env as never, { waitUntil: work => { later.push(work); } }, get);
  return { ask, calls, later, objects };
}

const teal = { source: "borrowed", icon: "https://cdn.example/teal" };

test("looks an app's icon up once, then answers with the kept copy", async () => {
  const { ask, calls } = setup(teal);
  const first = await ask("/apps/fm.teal");
  expect(first!.headers.get("content-type")).toBe("image/webp");
  expect(new Uint8Array(await first!.arrayBuffer())).toEqual(small);
  expect((await ask("/apps/fm.teal"))!.status).toBe(200);
  expect(calls).toEqual(["https://brand.waow.tech/xrpc/tech.waow.brand.getBrand?namespace=fm.teal", "https://cdn.example/teal"]);
});

test("an old copy answers at once and is looked up again behind it", async () => {
  const { ask, calls, later } = setup(teal, { age: 8 * 86_400_000 });
  await ask("/apps/fm.teal");
  expect(later.length).toBe(0);
  expect((await ask("/apps/fm.teal"))!.status).toBe(200);
  await Promise.all(later);
  expect(calls.length).toBe(4);
});

test("an app without an icon of its own is a kept 404", async () => {
  for (const brand of [{ source: "generated", icon: "data:image/svg+xml,x" }, { source: "declared", iconSource: "generated", icon: "https://x.example/i" }, { source: "declared" }]) {
    const { ask, objects } = setup(brand);
    const response = await ask("/apps/place.hud");
    expect(response!.status).toBe(404);
    expect(response!.headers.get("cache-control")).toContain("max-age=86400");
    expect(objects.size).toBe(0);
  }
});

test("a lookup that fails is never kept", async () => {
  const response = await setup(teal, { status: 503 }).ask("/apps/fm.teal");
  expect(response!.status).toBe(502);
  expect(response!.headers.get("cache-control")).toBe("no-store");
});

test("only takes the first two parts of a record name", async () => {
  const { ask, calls } = setup(teal);
  for (const path of ["/apps/teal", "/apps/fm.teal.feed", "/apps/FM.teal", "/apps/../fm.teal", "/images/fm.teal"]) expect(await ask(path)).toBeNull();
  expect((await ask("/apps/fm.teal", "POST"))!.status).toBe(405);
  expect(calls).toEqual([]);
});
