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
| labeler | public HTTP plus Fly | `GET https://moderation.plyr.fm/health` and public `queryLabels` | protected endpoints require `MODERATION_AUTH_TOKEN` |
| ATProto labeler account | app-password session | resolve `moderation.plyr.fm` and inspect its service declaration | `MODERATION_BSKY_PASSWORD` changes the account's declaration; it does not authorize label emission |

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
| `plyr-stg` | `frosty-math-37367092` | production: next's database is its `next-zig` branch (the name predates the staging teardown) |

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
| `plyr-fm-next-svelte` | `main` | preview builds (`target=preview`) |

## moderation credential matrix

| credential | authorizes | does not authorize |
|---|---|---|
| `MODERATION_AUTH_TOKEN` | `/emit-label`, `/internal/*`, reports, and other protected moderation-service endpoints | updating the ATProto labeler service record |
| `MODERATION_BSKY_PASSWORD` | an app-password session for the `moderation.plyr.fm` ATProto account, including its labeler declaration record | protected moderation-service HTTP endpoints |
| labeler signing key (Fly secret) | cryptographic signing inside `plyr-moderation` | operator login; it must never leave the service |

an app password and an API authorization token are not interchangeable. Check
for the required variable by name without printing its value. If
`MODERATION_AUTH_TOKEN` is unavailable for an operator action, stop and request
that capability instead of trying unrelated credentials.

`MODERATION_AUTH_TOKEN` is a single shared key: it authorises, but it does not
identify. Every write to the moderation event log therefore carries an `actor`
you supply, which is attribution rather than authentication — a claim about who
acted, only as trustworthy as the key. Use a name that says what you are
(`service:copyright-scan`, a handle, `verification:...`), never a generic one.

## production deployment

Merge to `main`. Each part's workflow deploys it; there is no release step.

## known tooling gaps

the access preflight prevents discovery delays, but this workflow gap still
needs product work:

1. [generic label emission and cache invalidation](https://github.com/zzstoatzz/plyr.fm/issues/1678)
   have no first-class operator CLI or generic-label UI; the protected HTTP
   endpoint is the only write API
track these gaps in GitHub rather than embedding fragile secret-extraction or
container-shell workarounds in agent instructions.
