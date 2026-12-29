# backend structure

One binary, several roles. Arrows are data flow; each box writes only its own
tables (listed below).

```mermaid
flowchart LR
  net{{jetstream}} --> ingester
  subgraph pg["Postgres"]
    index[plyr_index]
    catalog[plyr_catalog]
    playback[plyr_playback]
    account[plyr_account]
    moderation[plyr_moderation]
    quota[plyr_quota]
  end
  ingester --> index
  ingester --> catalog
  account_reconciler --> index
  api --> account
  api --> index
  api --> quota
  api --> playback
  jams --> playback
  jams --> account
  redis[(Redis)] <--> jams
  osprey[osprey worker] --> moderation
  osprey --> quota
  herald[herald] -. reads .-> moderation
  clients([web + app]) --> api & jams
  clients --> audio[audio worker + R2]
  audio --> processing[processing]
```

Inside a role, modules stack one way: `api/` → `application/` → `index/`
(read stores) for reads; `ingest/` → `projection/` for writes; `coordinator/`
→ `jams/` for the queue. `atproto/`, `net/`, `domain/` and `identity/` are
shared by everyone.

## who writes what

One binary runs every role (`MODE` or the Fly process group picks it). Each
table has one writing module; everything else reads.

| role | module | writes |
| --- | --- | --- |
| ingester | `internal/projection` | `plyr_index.track_records`, `track_tag_records`, `list_records`, `list_members` (its triggers stamp `plyr_catalog.list_first_seen` and `list_member_adds`, when each track first showed up in a list; `track_records`' stamps `plyr_catalog.track_files`, the files each track named while public), `like_records`, `profile_records`, `comment_records`, `repo_heads`, `record_rejections` |
| ingester | `internal/ingest` | `plyr_index.relay_cursors` (stream sources) |
| ingester (side thread) / mirror | `internal/delivery` | `plyr_catalog.track_delivery_origins`, `open_files` (files something public names, which the audio worker was told to serve), `closed_files` (files it was told to stop serving), `plyr_index.track_mirror_attempts`, `track_measured_durations` (duration prober), `track_waveforms` (waveform prober) |
| ingester (side thread) | `internal/identity` | `plyr_index.actor_identities` |
| ingester (+ side thread refresh) | `internal/space` (`access_index`) | `plyr_index.access_records` (copies of artists' policies and storefront receipts that checkAccess reads first) |
| account_reconciler | `internal/account` | `plyr_index.account_availability`, `account_status_checks` |
| api | `internal/metrics` | `plyr_playback.track_metrics`, `play_receipts`, `play_cooldowns` through `plyr_playback.record_play()`; `app_plays` |
| api | `internal/notification` | `plyr_account.notification_seen` |
| api | `internal/radio` | `plyr_playback.radio_rotations` (pinned loops; pruned as new periods are written) |
| jams (coordinator) | `internal/jams` | `plyr_playback.queue_records`, `plyr_playback.jam_room_records` (Redis holds the live copy) |
| jams (coordinator) | `internal/coordinator` | `plyr_account.preferences` |
| jams (coordinator) | `internal/account/terms.zig` | `plyr_account.terms_acceptances` (insert only: which terms version each account accepted, and when; the upload admission reads it) |
| api, Osprey worker | `internal/quota` (migration 0064's functions) | `plyr_quota.usage`, `standing` |
| Osprey worker (`services/osprey`) | its store | `plyr_moderation.rule_cursors`, `scans`, `image_scans`, `scan_holds`, flag rows in `events` |
| api, rules runner (`services/moderation`) | `plyr_moderation.record_entry()` (migration 0075) | decision rows in `events`, and their projection on `plyr_moderation.track_policies` / `list_policies` / `account_label_policies` |
| api | `internal/moderation` (`postgres_agent_keys`) | `plyr_moderation.agent_keys` |
| rules runner (`services/moderation`) | its store | `plyr_moderation.rule_verdicts` |

`catalog_reconciler` and `repair` write through `internal/projection` like the
ingester. A new writer for an existing table belongs in that table's module.

## the index can be dropped

`plyr_index` holds only what comes back from people's repositories, or from
their public audio (`track_measured_durations`, `track_waveforms`,
`track_embeddings`, `atlas_snapshots`). Everything nobody else knows lives in
another schema, so a new table goes in `plyr_index` only if losing it is fine.
[Rebuilding the index](rebuild-index.md) has the rehearsal that checks this.

Tables that moved out in migration 0086 still answer to their old `plyr_index`
names, through views, until nothing uses those.

## source layout

- `src/api/`: HTTP for the `api` role (router, one file per resource).
- `src/internal/coordinator/`: the `jams` role's process: websocket server,
  room join, preferences, and the upload/download authorize routes.
- `src/internal/jams/`: rooms and queues only (model, protocol, store, people,
  tickets, room admission).
- `src/internal/net/`: SSRF-safe endpoint resolution and pinned TLS, shared by
  every module that fetches from a PDS or DID host.
- `src/internal/atproto/`: record parsing, space addresses (`space_uri.zig`)
  and the one service-JWT verifier (`service_auth.zig`) both servers use,
  with the callers' keys it keeps for a few minutes (`signing_keys.zig`).
- `src/internal/space/`: the access core (Decider, policies, payment evidence).
- `src/internal/quota/`: metered allowances. Meters (`scan_seconds` a day,
  `reports` an hour), per-tier allowances, account tiers (earned from clean
  scans, or set by an operator, later by a plan) and a global ceiling per
  meter all live in `plyr_quota`. The rules are database functions
  (`plyr_quota.spend`, `release`, `record_outcome`), so the api and the Python
  Osprey worker get one answer in their own transactions; nothing reads or
  writes the tables directly. A new limit is a meter row and a `spend` call,
  not another counter in its caller.
