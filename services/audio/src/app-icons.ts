/**
 * Icons of other apps on the network, by the first two parts of their record names (`fm.teal` for teal.fm).
 *
 *   GET/HEAD /apps/{namespace}   a 96px WebP, or 404 when the app has no icon of its own
 *
 * brand.waow.tech knows whose icon a namespace wears, but can take seconds to find out. So it is asked once per app:
 * the small copy is kept in R2, answers from the edge, and is looked up again behind an answer once it is a week old.
 */

import { followBlob, MAX_BYTES, resize, sniff, type ImageEnv } from "./images.ts";

type Fetch = typeof fetch;

const BRAND = "https://brand.waow.tech/xrpc/tech.waow.brand.getBrand";
const PATH = /^\/apps\/([a-z][a-z0-9-]{0,62}\.[a-z0-9][a-z0-9-]{0,62})$/;
const WIDTH = 96;
const STALE_AFTER = 7 * 86_400_000;
const LOOKUP_TIMEOUT = 15_000;
const DAY = "public, max-age=86400, stale-while-revalidate=604800";
const CORS = { "access-control-allow-origin": "*", "timing-allow-origin": "*" };

export async function routeAppIcons(request: Request, env: ImageEnv, ctx: Pick<ExecutionContext, "waitUntil">, get: Fetch = fetch): Promise<Response | null> {
  const app = PATH.exec(new URL(request.url).pathname)?.[1];
  if (!app) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return miss(405, "no-store");
  const key = `apps/${app}`;
  const kept = await env.IMAGES.get(key);
  if (kept) {
    // a failed second look keeps the copy we have
    if (Date.now() - kept.uploaded.getTime() > STALE_AFTER) ctx.waitUntil(copyIcon(env, key, app, get).catch(() => null));
    return icon(request, app, await kept.arrayBuffer());
  }
  try {
    const copied = await copyIcon(env, key, app, get);
    return copied ? icon(request, app, copied) : miss(404, DAY);
  } catch (error) {
    console.warn(`no icon for ${app} this time: ${(error as Error)?.message ?? error}`);
    return miss(502, "no-store");
  }
}

/** The app's icon, resized and kept; null when it has none. Throws when we couldn't find out. */
async function copyIcon(env: ImageEnv, key: string, app: string, get: Fetch): Promise<ArrayBuffer | null> {
  const timed: Fetch = (input, init) => get(input, { ...init, signal: AbortSignal.timeout(LOOKUP_TIMEOUT) });
  const answer = await timed(`${BRAND}?${new URLSearchParams({ namespace: app })}`);
  if (!answer.ok) throw new Error(`brand answered ${answer.status}`);
  const { brands } = await answer.json() as { brands?: { icon?: unknown; source?: unknown; iconSource?: unknown }[] };
  const brand = brands?.[0];
  if (!brand) throw new Error("brand answered without a brand");
  // a generated icon is a letter on a tile, which the apps draw themselves
  if ((brand.iconSource ?? brand.source) === "generated" || typeof brand.icon !== "string" || !brand.icon.startsWith("https://")) return null;
  const response = await followBlob(brand.icon, timed);
  if (!response?.ok) throw new Error(`the icon answered ${response?.status ?? "with a bad redirect"}`);
  if (Number(response.headers.get("content-length")) > MAX_BYTES) return null;
  const original = await response.arrayBuffer();
  if (original.byteLength > MAX_BYTES || !sniff(new Uint8Array(original))) return null;
  const small = await resize(env, original, WIDTH);
  if (!small) throw new Error("resize failed");
  await env.IMAGES.put(key, small, { httpMetadata: { contentType: "image/webp", cacheControl: DAY } });
  return small;
}

function icon(request: Request, app: string, bytes: ArrayBuffer): Response {
  return new Response(request.method === "HEAD" ? null : bytes, { headers: {
    ...CORS, "content-type": "image/webp", "content-length": String(bytes.byteLength), "cache-control": DAY, "cache-tag": `app-${app}`,
  } });
}

function miss(status: number, cacheControl: string): Response {
  return new Response("no icon", { status, headers: { ...CORS, "cache-control": cacheControl } });
}
