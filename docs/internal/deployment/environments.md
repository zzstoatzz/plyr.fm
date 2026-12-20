---
title: "environments"
---

plyr.fm has two environments: your machine and production. There is no
staging (retired 2026-12-20; it cost more than it caught). Test locally, then
merge: a merge to `main` ships to production.

## local

The commands for each part are in [next/README.md](../../../next/README.md#develop).
The web client runs at `http://127.0.0.1:5174` against the production API,
which allows that origin. Signed-in behaviour is testable without a PDS
account through the queue fixture, which runs local coordinators against the
compose Redis and Postgres. Local runs and fixtures use the `fm.plyr.dev.*`
namespace, never `fm.plyr.*`.

## production

Every deploy runs from GitHub Actions on a merge to `main` that touches the
part, or by manual dispatch. Never deploy from a laptop.

| part | workflow | where it runs |
|---|---|---|
| api + jetstream ingester (`next/backend`) | `deploy-next.yml` | Fly `plyr-api-zig-canary` → api.plyr.fm (and api.next.plyr.fm, kept as a DID) |
| web (`next/web`, `next/core`) | `check-svelte-next.yml` | Cloudflare Pages `plyr-fm-next` → plyr.fm (`target=preview` dispatch builds to `plyr-fm-next-svelte` first) |
| iOS app JS | `next-ota.yml` | Expo over-the-air update |
| iOS app builds | `next-testflight.yml` / nate's mac | TestFlight |
| audio + image workers | `deploy-next-audio.yml` | Cloudflare Workers + R2 |
| upload processing | `deploy-next-processing.yml` | Fly `plyr-next-processing` |
| jams state | `deploy-next-jams.yml` | Fly `plyr-redis-jams-next` (jams coordinator: `plyr-jams-next`, jams.next.plyr.fm) |
| moderation MCP | `next-moderation.yml` | Fly `plyr-next-moderation-mcp` |
| osprey, herald | `next-osprey.yml`, `next-herald.yml` | GitHub Actions jobs (osprey every 10 minutes) |
| space stream | `next-space-stream.yml` | Cloudflare Worker |
| docs | `deploy-next-docs.yml` | docs.plyr.fm (wisp.place on pds.plyr.fm) |
| lexicons + permission sets | `publish-lexicons.yml` | plyr.fm's PDS |
| radio | `deploy-radio.yml` (dispatch) | Fly `plyr-radio` |

The database is the Neon branch marked `plyr-zig-next` (project `plyr-stg`,
named before staging was retired; it is production). `scripts/migrate` in
`next/backend` refuses any database without that marker.

After a deploy, the post-deploy live checks run as the dedicated live-check
accounts on pds.plyr.fm and delete the test tracks they upload. A bad deploy is
fixed forward or reverted with another merge; the web deploy records the
previous Pages deployment ID for a rollback.
