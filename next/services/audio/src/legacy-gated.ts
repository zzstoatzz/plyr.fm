import { ownerHash, signedClaim } from "./upload-capability.ts";

// Audio of tracks gated on the old plyr.fm, copied once into this bucket under
// legacy-gated/<did>/<rkey>. Only the track's own artist reads it, with a
// capability the coordinator signs after checking their service token, so their
// app can move it into a space on their PDS.

export type LegacyClaim = { version: 2; purpose: "legacy-gated"; owner: string; recordUri: string; expiresAt: number };
type Env = { AUDIO: R2Bucket; UPLOAD_CAPABILITY_SECRET?: string; UPLOAD_ALLOWED_ORIGINS?: string };

export function validLegacyClaim(value: unknown, now = Date.now()): value is LegacyClaim {
  if (value === null || typeof value !== "object") return false;
  const claim = value as Record<string, unknown>;
  return claim.version === 2 && claim.purpose === "legacy-gated"
    && typeof claim.owner === "string" && /^did:(plc|web):[A-Za-z0-9._:%-]+$/.test(claim.owner)
    && typeof claim.recordUri === "string" && claim.recordUri.startsWith(`at://${claim.owner}/`) && claim.recordUri.split("/").length === 5
    && typeof claim.expiresAt === "number" && Number.isSafeInteger(claim.expiresAt) && claim.expiresAt > now && claim.expiresAt <= now + 600000;
}

export const legacyKey = (owner: string, rkey: string) => `legacy-gated/${owner}/${rkey}`;

export async function routeLegacyGated(request: Request, env: Env, now = Date.now()): Promise<Response | null> {
  const match = /^\/v1\/legacy-gated\/([a-f0-9]{64})\/([A-Za-z0-9._:~-]{1,512})$/.exec(new URL(request.url).pathname);
  if (!match) return null;
  const origin = request.headers.get("origin");
  if (origin && !env.UPLOAD_ALLOWED_ORIGINS?.split(",").map(value => value.trim()).includes(origin)) return new Response(null, { status: 403 });
  const cors = { "access-control-allow-origin": origin ?? "null", "access-control-expose-headers": "content-length, content-type", "x-content-type-options": "nosniff", vary: "origin" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "authorization" } });
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { ...cors, allow: "GET, OPTIONS" } });
  const claim = await signedClaim(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null, env.UPLOAD_CAPABILITY_SECRET);
  if (!validLegacyClaim(claim, now) || await ownerHash(claim.owner) !== match[1] || claim.recordUri.split("/")[4] !== match[2])
    return new Response(null, { status: 403, headers: cors });
  const object = await env.AUDIO.get(legacyKey(claim.owner, match[2]));
  if (!object) return new Response(null, { status: 404, headers: cors });
  const headers = new Headers(cors);
  object.writeHttpMetadata(headers);
  headers.set("content-length", String(object.size));
  headers.set("cache-control", "private, no-store");
  return new Response(object.body, { headers });
}
