# agent access preflight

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

## testing with a real account

Use the live-check accounts, never someone's own. Read the `secrets` skill
before touching credentials, print status codes only, and delete any test track
afterward.

## environment and resource map

There is no staging; a merge to `main` ships to production. See
[environments](../deployment/environments.md) for which workflow deploys what.

### Neon

| project | ID | purpose |
|---|---|---|
| `plyr` | `frosty-math-37367092` | production, on its `next-zig` branch |

### Fly.io

| app | purpose |
|---|---|
| `plyr-api-zig-canary` | production api (api.plyr.fm) and jetstream ingester |
| `plyr-jams-next`, `plyr-redis-jams-next` | jams coordinator and its redis |
| `plyr-next-processing` | upload processing |
| `plyr-radio` | radio syndication |
| `plyr-db-backup` | nightly database backup, one machine that runs once a day |
| `zds-plyr-fm` | pds.plyr.fm |

### Cloudflare Pages

| project | production branch | domain |
|---|---|---|
| `plyr-fm-next` | see `.tangled/workflows/web.yml` | `plyr.fm`, `www.plyr.fm`, `next.plyr.fm` |
