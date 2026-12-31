# environments

plyr.fm has two environments: your machine and production. There is no
staging (retired 2026-12-20; it cost more than it caught). Test locally, then
merge: a merge to `main` ships to production.

## local

The commands for each part are in [the README](../../../README.md#develop).
The web client runs at `http://127.0.0.1:5174` against the production API,
which allows that origin. Signed-in behaviour is testable without a PDS
account through the queue fixture, which runs local coordinators against the
compose Redis and Postgres. Local runs and fixtures use the `fm.plyr.dev.*`
namespace, never `fm.plyr.*`.

## production

Every deploy runs from CI on a merge to `main` that touches the part, or by
hand: `.tangled/workflows/*` on
[Tangled](https://tangled.org/plyr.fm/plyr.fm/pipelines). Never deploy from a laptop.

| part | workflow | where it runs |
|---|---|---|
| api + jetstream ingester (`services/api`) | `.tangled/workflows/deploy-api.yml` | Fly `plyr-api-zig-canary` → api.plyr.fm (and api.next.plyr.fm, kept as a DID) |
| web (`apps/web`, `packages/core`) | `.tangled/workflows/web.yml` | Cloudflare Pages `plyr-fm-next` → plyr.fm |
| iOS app JS | `.tangled/workflows/ota.yml`, by hand | Expo over-the-air update |
| iOS app builds | `.tangled/workflows/testflight.yml` / nate's mac | TestFlight |
| audio + image workers | `.tangled/workflows/audio.yml` | Cloudflare Workers + R2 |
| upload processing | `.tangled/workflows/processing.yml` | Fly `plyr-next-processing` |
| jams state | `.tangled/workflows/jams-redis.yml` | Fly `plyr-redis-jams-next` (jams coordinator: `plyr-jams-next`, jams.next.plyr.fm) |
| moderation MCP | `.tangled/workflows/moderation.yml` | Fly `plyr-next-moderation-mcp` |
| moderation worker (scans, rules, posts and messages) | by hand (`services/moderation-worker`) | Fly `plyr-moderation-worker`, a pass every 10 minutes |
| docs | `.tangled/workflows/docs.yml` | docs.plyr.fm (wisp.place on pds.plyr.fm) |
| lexicons + permission sets | `.tangled/workflows/lexicons.yml` | plyr.fm's PDS |
| radio | `.tangled/workflows/radio.yml` (by hand) | Fly `plyr-radio` |
| nightly database backup (`services/backup`) | `.tangled/workflows/backup.yml` | Fly `plyr-db-backup` → R2 `plyr-db-backups` |

The database is the Neon branch marked `plyr-zig-next` (Neon project `plyr`,
named `plyr-stg` until 2026-12-21). `scripts/migrate` in
`services/api` refuses any database without that marker. Deploys run it on a
machine of the api's Fly app (`services/api/scripts/canary_job database`), so CI
holds no login that can change the database's shape. Neon can restore it to any moment in
the last 7 days; older than that, or without Neon, see
[the nightly backup](../../../services/backup/README.md).

After a deploy, `.tangled/workflows/live.yml` checks plyr.fm as the dedicated
live-check accounts on pds.plyr.fm and deletes the test tracks it uploads. Run
any of `apps/web/scripts/check-live-*.mjs` by name with
`tangled pipeline trigger -R plyr.fm/plyr.fm -r "$(git rev-parse origin/main)" --ref refs/heads/main -w live.yml -i CHECKS="jam like"`. A bad deploy is
fixed forward or reverted with another merge; the web deploy logs the
previous Pages deployment ID for a rollback. There is no preview site either:
check web changes locally.

A run that dies with `microVM setup failed` never started: the CI machine didn't
boot. Nothing shipped, so start that workflow again with
`tangled pipeline trigger -R plyr.fm/plyr.fm -r "$(git rev-parse origin/main)" --ref refs/heads/main -w <workflow>.yml`.
