# backend structure

One binary, several roles. Arrows are data flow; each box writes only its own
tables (listed below).

```mermaid
flowchart LR
  net{{jetstream}} --> ingester
  hosts{{space hosts}} --> stream[space-stream worker] --> space_consumer
  subgraph pg["Postgres"]
    index[plyr_index]
    playback[plyr_playback]
    account[plyr_account]
    moderation[plyr_moderation]
    quota[plyr_quota]
  end
  ingester --> index
  space_consumer --> index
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
| ingester | `internal/projection` | `plyr_index.track_records`, `track_tag_records`, `list_records`, `list_members` (its triggers stamp `list_first_seen` and `list_member_adds`, when each track first showed up in a list; not rebuilt by replay, which dates members by their list's createdAt), `like_records`, `profile_records`, `comment_records`, `repo_heads`, `record_rejections` |
| ingester | `internal/ingest` | `plyr_index.relay_cursors` (stream sources) |
| ingester (side thread) / mirror | `internal/delivery` | `plyr_index.track_delivery_origins`, `track_mirror_attempts`, `track_measured_durations` (duration prober), `track_waveforms` (waveform prober) |
| ingester (side thread) | `internal/identity` | `plyr_index.actor_identities` |
| ingester (side thread) | `internal/moderation` | `plyr_index.track_policies`, `account_label_policies`, the labeler's `relay_cursors` row |
| space_consumer (off in production) | `internal/space` (`postgres_sync_store`) | `plyr_index.space_records`, `space_cursors` |
| ingester (+ side thread refresh) | `internal/space` (`access_index`) | `plyr_index.access_records` (copies of artists' policies and storefront receipts that checkAccess reads first) |
| account_reconciler | `internal/account` | `plyr_index.account_availability`, `account_status_checks` |
| api | `internal/metrics` | `plyr_index.track_metrics` through `plyr_index.record_play()` |
| api | `internal/notification` | `plyr_account.notification_seen` |
| api | `internal/radio` | `plyr_playback.radio_rotations` (pinned loops; pruned as new periods are written) |
| jams (coordinator) | `internal/jams` | `plyr_playback.queue_records`, `plyr_playback.jam_room_records` (Redis holds the live copy) |
| jams (coordinator) | `internal/coordinator` | `plyr_account.preferences` |
| jams (coordinator) | `internal/account/terms.zig` | `plyr_account.terms_acceptances` (insert only: which terms version each account accepted, and when; the upload admission reads it) |
| api, Osprey worker | `internal/quota` (migration 0064's functions) | `plyr_quota.usage`, `standing` |
| Osprey worker (`services/osprey`) | its store | `plyr_moderation.rule_cursors`, `scans`, `image_scans`, `scan_holds`, flag rows in `events` |
| api, rules runner (`services/moderation`) | `plyr_moderation.record_entry()` (migration 0075) | decision rows in `events`, and their projection on `track_policies` / `list_policies` |
| api | `internal/moderation` (`postgres_agent_keys`) | `plyr_moderation.agent_keys` |
| rules runner (`services/moderation`) | its store | `plyr_moderation.rule_verdicts` |

`catalog_reconciler` and `repair` write through `internal/projection` like the
ingester. A new writer for an existing table belongs in that table's module.

## source layout

- `src/api/`: HTTP for the `api` role (router, one file per resource).
- `src/internal/coordinator/`: the `jams` role's process: websocket server,
  room join, preferences, and the upload/download authorize routes.
- `src/internal/jams/`: rooms and queues only (model, protocol, store,
  tickets, room admission).
- `src/internal/net/`: SSRF-safe endpoint resolution and pinned TLS, shared by
  every module that fetches from a PDS or DID host.
- `src/internal/atproto/`: record parsing, space addresses (`space_uri.zig`)
  and the one service-JWT verifier (`service_auth.zig`) both servers use.
- `src/internal/space/`: the access core (Decider, policies, payment evidence).
- `src/internal/quota/`: metered allowances. Meters (`scan_seconds` a day,
  `reports` an hour), per-tier allowances, account tiers (earned from clean
  scans, or set by an operator, later by a plan) and a global ceiling per
  meter all live in `plyr_quota`. The rules are database functions
  (`plyr_quota.spend`, `release`, `record_outcome`), so the api and the Python
  Osprey worker get one answer in their own transactions; nothing reads or
  writes the tables directly. A new limit is a meter row and a `spend` call,
  not another counter in its caller.
