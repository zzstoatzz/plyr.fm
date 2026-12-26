# COSTS.md

> **Mandate.** This file tracks the infrastructure costs attributed to **plyr.fm** and
> what we're doing to bring them down. It is the running record of what this project
> spends, why, and a changelog of changes that moved the number. If the spend here is
> unjustified, that's a signal to clean up — not to ignore it.

> The live feed is the `hub.waow.tech` aggregator. This file is the human-readable record.

---

## summary

**As of 2026-12-20, after the legacy teardown.** Figures are monthly and come from measured
usage × list price (Fly and Neon don't expose a per-project invoice here), so read them as
estimates to within a few dollars.

| provider | monthly | what it is |
|---|---:|---|
| **Fly.io** | **$31.26** | api, jams + its redis, processing, radio, moderation worker |
| **Neon** | **$19.70** | `plyr`, the live database (~22,250 CU-s/day, Dec 13–19, at $0.106/CU-h). 2 branches since 2026-12-21 |
| **AuDD** | **$5** | base plan; overage not visible from here |
| **Modal** | **$3.11** | CLAP embeddings, last 30 days |
| **Cloudflare** | **$2.06** | R2 (audio-prod, images-prod, newer uploads) + ~$1 domain; Pages free |
| **total** | **~$61** | |
| pds.plyr.fm (zds on Fly) | $4.76 | plyr.fm's own PDS; **~$66** with it |

Not counted: turbopuffer (bill not visible), Logfire (shared $49 plan, doesn't scale with plyr).

### the legacy teardown (2026-12-13 → 2026-12-20)

- **12-13 stopped** (cutover night): legacy cost about **$96/month** (Fly ~$35: relay-api,
  relay-api-staging, transcoders, moderation, 2 redis; Neon ~$58: `plyr-prd` $36.90,
  `plyr-moderation` $19.70, staging). Stopping it saved **~$93–94/month**.
- **12-20 deleted** (nate's go): Fly apps relay-api, relay-api-staging, plyr-transcoder(+staging),
  plyr-redis(+stg), plyr-moderation; Neon `plyr-prd` + `plyr-moderation`; R2 `audio-staging`
  and `audio-private-staging`. That saved about $1 more (disk for stopped machines + volumes).
- **kept**: `audio-prod` / `images-prod` (old tracks still play from them), Neon `plyr-stg` (next; renamed `plyr` 12-21).
- **final dump** of `plyr-prd` and `plyr-moderation` (restore-verified, row counts matched)
  is in R2 `plyr-pds/legacy/plyr-prd-final-2026-12-20/` and on nate's mac.

Earlier audits: [June to November 2026](research/2026-06-to-11-costs.md).

---

## how to refresh this file
- **Fly**: `fly machines list -a <app>` for inventory; reconcile $ against the Fly dashboard.
- **Neon**: `mcp__plugin_neon_neon__list_projects` for per-project `cpu_used_sec` / autoscale
  config; read the actual bill from the Neon console (org-level).
- **R2**: Cloudflare API `GET /accounts/{acct}/r2/buckets/{bucket}/usage` per bucket.
- **AuDD**: its dashboard; scan seconds are in `plyr_quota.usage`.
- **Modal / Replicate**: their dashboards (negligible, not tracked).
- The live feed itself: `https://hub.waow.tech/api/costs.json` (filter `project=="plyr.fm"`).

## changelog
- **2026-12-26** — a second api machine as a spare (nate's go): shared-cpu-1x, 256 MB, sjc, about $3/mo. The summary above is from before it.
- **2026-12-24** — nightly Postgres backups (`services/backup`): one Fly machine that runs a few minutes a day, ~2.5 GB in R2 `plyr-db-backups`, Neon restore window 6 hours → 7 days (history is billed on root branches only, and the live one is a child). Under $1/mo together.
- **2026-12-21** — staging + dev leftovers deleted (no staging from now on; merge = production): Pages `plyr-fm-stg`, `plyr-fm`, `plyr-fm-next-svelte`; R2 `images-staging`, `audio-dev`, `audio-private-dev`, `images-dev`; Neon `plyr-dev` + 9 archived branches (back under Launch's 10); Fly `plyr-radio-preview`. Neon `plyr-stg` renamed `plyr`. Backups on nate's mac (`~/tangled.org/_backups/`).
- **2026-12-20** — legacy deleted (see summary): ~$96/mo before the 12-13 stop, ~$61 now (+$4.76 PDS). dead legacy workflows removed from `.github/workflows`.
- **2026-10-22** — staging is on demand (#2202): the `app` scales to zero and `worker` +
  `jetstream` run only while a test or a manual wake needs them (`just staging-up` /
  `staging-down`; `.github/workflows/staging-machines.yml` rests them hourly when idle).
  This removes most of the ~$17.76/mo `relay-api-staging` compute; the hub's Fly line
  now prices machines by measured 7-day uptime, so it falls over the following week.
  Destroyed the stale stopped app machine `misty-frog-9969` (`7810309b335628`, failing
  health check). `api-recovery-stg-oct16` (`85e206b47e65e8`) remains the only app
  machine and carries the current deployment image; the stopped standby worker
  `e827009f530de8` is Fly's standby, not a leftover. `plyr-redis-stg` stays on.
- **2026-10-22** — scaled `plyr-radio-preview` to zero (~$4.15/mo): machine
  `2870904cd4d638` destroyed, volume `vol_r1jxeqkwggo5xo9r` kept; `just deploy-preview`
  in plyr-radio restores it.
- **2026-10-22** — known failure, not caused by the staging change:
  `test_large_flac_upload_and_playback` in `integration-tests.yml` fails with an R2 read
  timeout (same failure on 2026-10-21 before #2202; the workflow has failed most runs
  since 2026-10-19).
- **2026-06-17** — **applied the moderation fix:** `plyr-moderation` Neon endpoint
  `ep-frosty-credit-ae1vylok` switched from fixed 1 CU / no-suspend to autoscale 0.25–1 CU
  with scale-to-zero (5 min). Kills the ~720 always-on CU-h/mo.
- **2026-06-17** — rewrote `export_costs.py` to stop hard-coding: it now fetches Fly/Neon/
  Cloudflare from the `hub.waow.tech` feed and computes AuDD from our DB. Did the ground-truth
  audit behind it (Fly machine inventory, Neon per-project compute, R2 bucket sizes, AuDD usage).
  Surfaced the two costs the old page hid: real Fly compute (~$48 vs hard-coded $11.66, Redis
  omitted) and Neon's always-on 1-CU `plyr-moderation` project (~720 CU-h/mo — flagged for an
  autosuspend fix). Live total ~$68/mo vs the old page's ~$20.
- **2026-06-17** — initial cost notice (auto-scaffold; pointed at the live hub feed).
