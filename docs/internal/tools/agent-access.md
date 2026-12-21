---
title: "agent access preflight"
---

operational work should begin by proving access to the systems in scope. Do not
wait until an incident is underway to discover that a connector is missing, a
desktop restart is required, or a credential authorizes a different operation.

this runbook records capabilities, not secret values. Never print environment
values, connection strings, app passwords, API tokens, or Fly secrets while
performing the checks below.

## five-minute preflight

| system | preferred access | read-only proof | write-path note |
|---|---|---|---|
| GitHub | GitHub connector, then `gh` fallback | inspect the repository or run `gh auth status` | the connector installation may be read-only for PR creation; `gh` is the supported fallback |
| Fly.io | `fly` CLI | `fly auth whoami` and `fly status -a <app>` | production deploys happen through GitHub workflows, never `fly deploy` locally |
| Neon | Neon Postgres connector | search for `plyr` projects | name the project and environment before every query; do not expose connection strings |
| Cloudflare | Cloudflare connector | list Pages projects | installing or enabling the plugin may require restarting Codex before tools appear |

if a required capability is absent, report the exact missing system and action
immediately. For example: “Neon project discovery is unavailable” is actionable;
“I need more access” is not. After a connector is installed, restart Codex and
repeat the proof before continuing.

## production upload verification credentials

Read the `secrets` skill before using credentials. A rejected token in `.env`
does not establish that production authentication is unavailable: inspect the
canonical encrypted store and its README before asking for a browser login.

The store at `~/tangled.org/zzstoatzz.io/secrets/prod.yaml` contains
`atproto.plyr_fm.publishing_token`, the production `plyr.fm` publishing account
credential also consumed by the status workflow. Decrypt into process memory,
select only that key, and verify `/auth/me` and `/artists/me` with bearer auth.
Print HTTP status codes only. Do not copy it into `.env` or rotate it merely
because another token is stale.

Use an authorized, unlisted disposable track for upload/playback verification
and delete it afterward. Live checks run as the dedicated live-check accounts and
delete their own test tracks.

## environment and resource map

There is no staging; a merge to `main` ships to production. See
[environments](../deployment/environments.md) for which workflow deploys what.

### Neon

| project | ID | purpose |
|---|---|---|
| `plyr` | `frosty-math-37367092` | production: next's database is its `next-zig` branch (project was named `plyr-stg` until 2026-12-21) |

### Fly.io

| app | purpose |
|---|---|
| `plyr-api-zig-canary` | production api (api.plyr.fm) and jetstream ingester |
| `plyr-jams-next`, `plyr-redis-jams-next` | jams coordinator and its redis |
| `plyr-next-processing` | upload processing |
| `plyr-radio` | radio syndication |
| `zds-plyr-fm` | pds.plyr.fm |

### Cloudflare Pages

| project | production branch | domain |
|---|---|---|
| `plyr-fm-next` | see `check-svelte-next.yml` | `plyr.fm`, `www.plyr.fm`, `next.plyr.fm` |

## production deployment

Merge to `main`. Each part's workflow deploys it; there is no release step.
