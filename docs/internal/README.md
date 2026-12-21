---
title: "plyr.fm documentation"
---

Notes for people and agents working on plyr.fm. The guides for listeners,
artists and developers are at [docs.plyr.fm](https://docs.plyr.fm), built from
[docs/site](../site/README.md).

## each part of the app

- **[backend](../../backend/README.md)** - the api and ingester; more in [backend/docs](../../backend/docs/structure.md)
- **[app](../../app/README.md)** - the iOS and Android client, and [how to work on it](../../app/contributing/README.md)
- **[embed events](./frontend/next-embed-events.md)** - what embeds send the page around them

## architecture

- **[zig-backend.md](./architecture/zig-backend.md)** - how the api is put together
- **[zig-ingestion-transport.md](./architecture/zig-ingestion-transport.md)** - records from the network into Postgres
- **[zig-background-work.md](./architecture/zig-background-work.md)** - work outside a request
- **[next-play-accounting.md](./architecture/next-play-accounting.md)** - what counts as a play
- the rest of [architecture/](./architecture/) covers one route or projection each

## operations

- **[environments.md](./deployment/environments.md)** - what deploys where
- **[agent-access.md](./tools/agent-access.md)** - which systems you need and how to prove access
- **[logfire.md](./tools/logfire.md)** - traces and SQL query patterns
- **[status-maintenance.md](./tools/status-maintenance.md)** - the automated status podcast
- **[pdsx.md](./tools/pdsx.md)**, **[tap.md](./tools/tap.md)** - reading and syncing AT Protocol records
- **[plyrfm.md](./tools/plyrfm.md)** - Python SDK, CLI and MCP server
- **[skills.md](./tools/skills.md)** - agent skills for this repo

## moderation

- **[label policy](./moderation/label-policy.md)** - what each label family does, and who decides
- **[copyright detection](./moderation/copyright-detection.md)** - what counts as evidence, and the measurements behind it
- **[the log and queue](../../backend/docs/moderation.md)** - how it runs today

`plans/`, `research/`, `retrospectives/` and `podcasts/` are dated history.
They keep the paths and names of their day.
