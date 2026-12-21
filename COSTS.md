# COSTS.md

> **Mandate.** This file tracks the infrastructure costs attributed to **plyr.fm** and
> what we're doing to bring them down. It is the running record of what this project
> spends, why, and a changelog of changes that moved the number. If the spend here is
> unjustified, that's a signal to clean up — not to ignore it.

> **There is no `/costs` page anymore.** plyr.fm moved to next on 2026-12-13 and `/costs`
> redirects to `/stats`. The old `export_costs.py` feed went away with legacy. The live
> cost feed is the `hub.waow.tech` aggregator, and this file is the human-readable record.

---

## summary

**As of 2026-12-20, after the legacy teardown.** Figures are monthly and come from measured
usage × list price (Fly and Neon don't expose a per-project invoice here), so read them as
estimates to within a few dollars.

| provider | monthly | what it is |
|---|---:|---|
| **Fly.io** | **$31.26** | next api, jams + its redis, processing, radio, moderation worker |
| **Neon** | **$19.70** | `plyr` (was `plyr-stg`), next's live database (~22,250 CU-s/day, Dec 13–19, at $0.106/CU-h). 2 branches since 2026-12-21 |
| **AuDD** | **$5** | base plan; overage not visible from here |
| **Modal** | **$3.11** | CLAP embeddings, last 30 days |
| **Cloudflare** | **$2.06** | R2 (audio-prod, images-prod, next's buckets) + ~$1 domain; Pages free |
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

The June 2026 and November figures below are historical.

---

## detail by provider (historical, 2026-06-17)

### Fly.io — compute

Measured from `fly machines list` on 2026-06-17. Fly bills running time; **stopped**
machines incur ~$0 compute (volumes still bill). The per-app estimate below uses Fly's
shared-cpu list prices for the **running** machines; the inventory column counts every
machine (matches the `hub.waow.tech` inventory estimate, which is higher because it
doesn't discount stopped machines).

| app | machines | running est | inventory est (hub) |
|---|---|---|---|
| `relay-api` (prod backend) | 2×2GB worker, 2×1GB app — 2 running (1×2GB, 1×1GB), 2 stopped | ~$14.4 | $21.71 |
| `relay-api-staging` | 3×1GB — 2 running, 1 stopped | ~$11.4 | $14.92 |
| `plyr-moderation` | 1×256MB running | ~$1.9 | $3.19 |
| `plyr-redis` (prod) | 1×256MB running + 1GB vol | ~$2.1 | $3.19 |
| `plyr-redis-stg` | 1×256MB running + 1GB vol | ~$2.1 | $3.19 |
| `plyr-transcoder` | 2×1GB, both stopped (app suspended) | ~$0 | $2.08 |
| **total** | | **~$32** | **~$48** |

List prices used (shared-cpu-1x, 24/7): 256MB ≈ $1.94, 1GB ≈ $5.70, 2GB ≈ $8.69; volume $0.15/GB-mo.

- **prod vs non-prod**: prod ≈ relay-api + plyr-moderation + plyr-redis ≈ **$18 running**;
  non-prod ≈ relay-api-staging + plyr-redis-stg ≈ **$14 running** (the transcoder is idle/suspended).
- **truth source**: the Fly billing dashboard. The CLI doesn't expose a per-app invoice,
  so the above is an estimate. Reconcile against the dashboard before trusting to the dollar.

### Neon — postgres (serverless)

Neon billing is **org-level on a single plan** (org `nate`, `org-old-king-77916016`), not
per-project, so there is no clean per-project invoice. 4 of the org's 5 projects are plyr
(`plyr-prd`, `plyr-stg`, `plyr-dev`, `plyr-moderation`); the 5th (`follower-weight`) is unrelated.

**Storage is negligible** everywhere (all projects < 100 MB; prd is ~62 MB). **Compute
dominates**, and compute is billed in CU-hours. Month-to-date CU usage (≈17 days into the
billing month, `cpu_used_sec` / 3600, projected to a full month):

| project | autoscale (min–max CU) | suspend | MTD CU-h | ~full-month CU-h |
|---|---|---|---|---|
| `plyr-moderation` | **1–1 (fixed, always on)** | **disabled** | 402 | **~720** |
| `plyr-prd` | 0.25–2 | disabled | 202 | ~360 |
| `plyr-stg` | 0.25–1 | disabled | 101 | ~180 |
| `plyr-dev` | 0.25–0.25 | disabled | 6 | ~11 |

> ⚠️ **`plyr-moderation` runs a fixed 1 CU with autosuspend disabled — it never scales
> down.** That's ~720 CU-hours/month from a labeler that is idle most of the time, and it's
> the single largest compute consumer in the Neon footprint. This is exactly the cost the
> public page's flat "$5/month neon" hides. **Top cost-reduction target.**

Dollar figure depends on the org's plan tier (Launch includes 300 CU-h; overage ~$0.16/CU-h),
which can't be read from here — **verify the actual invoice in the Neon console.** Plan on it
being **well above the $5 the page claims** given ~1,250 plyr CU-h/month.

### Cloudflare — R2 + Pages + domain

R2 storage measured via the R2 usage API on 2026-06-17:

| bucket | objects | size |
|---|---|---|
| `audio-prod` | 939 | 19.79 GiB |
| `images-prod` | 660 | 0.42 GiB |
| `audio-private-prod` | 4 | 0.14 GiB |
| `audio-staging` | 320 | 0.47 GiB |
| `audio-dev` | 21 | 0.24 GiB |
| (other staging/dev/private + `plyr-stats`) | ~43 | < 0.02 GiB |
| **total** | | **~21.1 GiB** |

- **R2 storage**: 21.1 GiB − 10 GiB free = ~11 GiB billable × $0.015/GB-mo ≈ **$0.17/mo**.
  Egress is free (the reason we're on R2); Class A/B ops are negligible at this volume.
- **Pages**: free tier. **$0**.
- **Domain**: `plyr.fm` registration ≈ **~$1/mo** amortized.
- **Cloudflare total ≈ $1.2/mo.** (The old hard-coded $0.16 for R2 happens to still be about right.)

### AuDD — copyright detection

Measured from `copyright_scans ⋈ tracks` on prod (`plyr-prd`) on 2026-06-17:

- 58 scans in the last 30 days → **2,436 derived API requests** (1 req = 12s of audio).
- Free tier is 6,000 requests/month → **$0 overage**.
- **AuDD total = $5.00/mo** (indie-plan base only).

### Modal — CLAP mood-search embeddings  *(unverified)*

The `vibe-search` feature embeds audio/text via the Modal CLAP service
(`zzstoatzz--plyr-clap-*`). No Modal CLI or token is available locally, so spend can't be
measured from here. Modal includes a free monthly credit and the service scales to zero;
expected **~$0 (free-tier)**, but **confirm in the Modal dashboard**.

### Replicate — genre classification  *(unverified)*

Genre auto-tagging runs effnet-discogs on Replicate (scales to zero, ~$0.00019/run). No
token locally to query usage. Expected **< $1/mo**; confirm in the Replicate dashboard.

---

## what the `/costs` page used to get wrong

Until 2026-06-17 the page was fed by `export_costs.py`'s `FIXED_COSTS`, last touched
**2025-12-26**:

- **Fly** hard-coded at $11.66, **omitting `plyr-redis` and `plyr-redis-stg`**. Real ~$48.
- **Neon** hard-coded flat **$5.00**; the real driver (always-on moderation CU) was invisible.
- **Cloudflare** $1.16 — about right, but now reads from the feed (currently $0, unattributed).
- **AuDD** was already computed live — kept.

**Fixed:** the script now fetches Fly/Neon/Cloudflare from the `hub.waow.tech` feed
(`project=="plyr.fm"`) and computes AuDD from our DB. No dollar figures are hard-coded;
the only manual input is which services count as plyr.fm, and that mapping lives upstream
in `my-prefect-server`, not in this repo.

---

## how we might bring this down
- **`plyr-moderation` Neon project — ✅ DONE (2026-06-17):** endpoint `ep-frosty-credit-ae1vylok`
  was pinned at a fixed 1 CU with autosuspend off (~720 CU-h/mo always-on for a mostly-idle
  labeler). Now **autoscales 0.25–1 CU with scale-to-zero after 5 min idle** — it idles down to
  zero between scans. The single biggest hidden cost, eliminated.
- **non-prod Fly machines** (`relay-api-staging`, `plyr-redis-stg`): scale to zero when idle
  (`auto_stop_machines`) or tear down between use.
- **`plyr-transcoder`** is suspended with 2 idle 1GB machines — fine while idle, but delete
  the machines if it stays unused so it stops showing up in inventory estimates.
- **`relay-api`** is the biggest Fly line — right-size the 2GB worker and confirm the stopped
  machines actually stay stopped (auto-stop behaving) before anything else.
- **R2** is already cheap (~$0.17); no action needed.

## how to refresh this file
- **Fly**: `fly machines list -a <app>` for inventory; reconcile $ against the Fly dashboard.
- **Neon**: `mcp__plugin_neon_neon__list_projects` for per-project `cpu_used_sec` / autoscale
  config; read the actual bill from the Neon console (org-level).
- **R2**: Cloudflare API `GET /accounts/{acct}/r2/buckets/{bucket}/usage` per bucket.
- **AuDD**: query `copyright_scans ⋈ tracks` for 30-day requests (see `export_costs.py`).
- **Modal / Replicate**: their dashboards (negligible, not tracked).
- The live feed itself: `https://hub.waow.tech/api/costs.json` (filter `project=="plyr.fm"`).

## changelog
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

## Next backend checkpoint: November 4, 2026

Read-only inventory and usage sampled November 5 UTC / November 4 local. This
is an incremental Next estimate, not the whole production bill or an invoice.
Budget **roughly $30–35/month at the observed baseline**, plus unmeasured
requests, transfer and shared service usage. Do not reuse June's headline as a
current estimate for the rewrite.

| Component | Observed basis | Monthly estimate / limitation |
|---|---|---|
| Zig API and ingester | Fly plyr-api-zig-canary: API shared-1x/256MB in iad, stopped at inspection; ingester shared-2x/1GB in sjc, started. Feed reports API 8% uptime, ingester 100%. | Feed estimates $8.07 using July rates. Current published October rates imply about $7.39 for always-on ingester plus ~$0.18 at 8% API uptime. Region/invoice adjustments not reconciled. |
| Redis | Fly plyr-redis-next, shared-1x/256MB in iad, running, no volume mount. | Feed $2.02; published October baseline ~$2.19. This is a separate always-on dependency, not free inside the API VM. |
| Postgres | plyr-stg / next-zig branch br-rapid-frog-af0th9op, endpoint ep-little-band-afax917w, 0.25–1 CU, autosuspend disabled. November 3/4 full UTC days consumed 21,806/21,804 CU-seconds respectively. | 6.06 CU-hours/day ×30×$0.106 ≈ **$19.26/month compute** at measured load. Continuous 1 CU would be ~$76.32/30 days. This is a scenario, not expected usage. |
| Audio mirror | Feed: plyr-next-audio, 7.64 GB stored. | $0.11/month allocated storage estimate after shared free tier. Requests/Worker CPU are not included in that number. |
| Shared services and other usage | Next currently reads production radio and auth previews. Future transcoding/moderation/CLAP use needs attribution. | Not charged a second full copy here; incremental usage, network, stopped rootfs, database storage/history and branch allowances are not fully reconciled. |

Neon usage comes from get_branch_consumption for November 3–5 UTC, not the
project's zero-valued cpu_used_sec field. list_branches identifies next-zig;
list_postgres_endpoints establishes actual compute limits and disabled suspend.
The branch's logical database size is ~61 MB; daily public transfer was ~41 MB
and ~31 MB. Storage/history billing is not the same as logical database size.

Sources: [live feed](https://hub.waow.tech/api/costs.json), generated
2026-11-04T08:01:20Z; live Fly machine inventory; Neon branch consumption and
endpoint APIs; [October Fly prices](https://fly.io/pricing-update/) and
[Neon Launch prices](https://neon.com/pricing). Feed amounts are cents. Its
Neon line is still a $3.80 project allocation with overage uncomputed; it does
not represent this branch's measured compute. The feed's Fly estimates also
explicitly exclude stopped rootfs. Neither is an exact bill.

The useful baseline is therefore roughly $10 Fly + $19 Neon + mirror storage,
before the unmeasured items above. Track these with subsequent cycle reviews;
no resources or billing settings were changed in this inspection. In particular,
API scale-to-zero does not make the continuously indexing backend scale to zero.

Later in this cycle, the Next API moved from iad to sjc, leaving exactly one
shared-1x/256MB API and the existing shared-2x/1GB ingester. Auto-stop/auto-start
is unchanged; the relocation did not add an always-on service. The earlier
uptime sample is historical, not a post-move measurement. Durable play receipts
are permanently retained per submitted occurrence, including suppressed ones;
monitor journal growth and database storage rather than assuming the initial
61MB branch size stays constant.


### November 6 Jam cost addendum

The real-time Jam MVP adds two 256 MB Zig coordinators and one dedicated 256 MB
Redis machine with a 1 GB persistent volume. The [Jam completion audit](docs/research/2026-11-06-jams-live-verification.md)
records an estimated **~$6.72/month additional baseline**, using prices checked
November 5, excluding egress/snapshots. This was not included in the November 4
$30–35 Next baseline above. No billing query was rerun for this documentation
update; neither estimate is a refreshed invoice or a usage ceiling. Redis has
one persistent primary; storage failover is not included in that estimate.

### November 7 personal queue cost addendum

Personal queue synchronization (#2448–#2451, #2453) reuses the Jam coordinators and
persistent Redis. This cycle adds no machine, volume or Postgres table, and
progress samples do not write to Postgres. It does add Redis memory, AOF writes,
WebSocket traffic and batched catalog reads; those are usage costs, not free capacity.

Personal state intentionally has no idle TTL. Each queue holds at most 200
references; command and event history are bounded and expire separately. A local
200-reference fixture serialized to 61,801 bytes. Eight retained full-state events
can therefore consume roughly another 0.5 MB for an active full queue, before Redis
and allocator overhead. This is a fixture size, not a measured per-user average.
The existing 128 MB Redis limit uses `noeviction`: monitor retained state and
admission/write failures before expanding usage. Redis remains one primary.
The November 4/5 estimates above were not refreshed into a November 7 invoice.

### November 12 daily-driver cost checkpoint

Read-only inspection of the [live feed](https://hub.waow.tech/api/costs.json),
generated `2026-11-12T08:02:09.987369Z`. Amounts below convert its cents to USD.
These are monthly estimates from measured uptime/list prices, not invoices.

| Identified Next resource | Monthly estimate |
| --- | ---: |
| Zig API/ingester (`plyr-api-zig-canary`) | $8.44 |
| `plyr-redis-next` | $2.02 |
| Two Jam coordinators | $4.04 |
| Jam Redis compute, volume and snapshots | $2.18 |
| Next audio R2 storage | $0.11 |
| **Identified Next subtotal, excluding Postgres and other gaps** | **$16.79** |

The feed's `plyr.fm` project subtotal is $51.95 ($49.66 Fly, $2.29 Cloudflare).
It omits $6.33 of identifiable Next Jam/R2 resources marked `unattributed`, so
the combined identified estimate is $58.28 before missing costs.
Neon explicitly reports no reconciled usage amount; AuDD, AI services, network,
stopped root filesystems and other excluded usage are not proved free. The
November 4 measured Postgres baseline is historical, not a refreshed November 12
measurement. Do not present either subtotal as the complete cost of Next.

The current `relay-api` estimate is $22.96/month, but retiring it requires moving
its worker responsibilities as well as API traffic. Moderation, transcoding,
radio and storage do not disappear because the client changes. Running both
stacks has not yet established cheaper overall operation. Record the actual
retirement set and refreshed database consumption at cutover; do not subtract
the whole legacy footprint speculatively. No resources or billing settings were
changed by this inspection.

### November 12 warm API floor

The Next API keeps one existing 256 MB machine warm in `sjc` to avoid a measured
2.225-second first request from a stopped machine. No replica or larger machine
is added. The November 12 feed observed that API at 21% uptime; using its roughly
$2.02/month estimate for a continuously running shared-1x/256MB machine implies
about $1.60/month incremental compute at that previous duty cycle, or roughly
$2/month over a completely idle API. Regional prices and actual billing can
differ; these are planning estimates, not a refreshed invoice. The ingester and
database remain unchanged. This intentional latency tradeoff does not establish
cheaper overall operation; the retirement and coverage gaps above still apply.

### upload processing executor (November 12)

Next processing runs in its own `plyr-next-processing` app: one shared-cpu-1x/1 GiB
machine in `iad`, kept running. At [Fly's current rates](https://fly.io/pricing/)
that is approximately $6.70 per 30 days of continuous compute. North American
egress is separately $0.02/GB; rendition writes also incur R2 storage/operation
charges. The legacy `plyr-transcoder-staging` app returns to auto-stop/minimum-zero.
This is a configuration estimate, not a measured invoice.
