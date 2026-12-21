<p align="center">
  <a href="https://plyr.fm"><img src="frontend/src/lib/assets/logo.svg" alt="plyr.fm record logo" width="128" height="128"></a>
</p>

<h1 align="center">plyr.fm</h1>
<p align="center"><strong>audio streaming on ATProto</strong><br>put something on. make something of your own.</p>
<p align="center">
  <a href="https://plyr.fm">listen</a> ·
  <a href="https://docs.plyr.fm/artists/">publish audio</a> ·
  <a href="https://docs.plyr.fm">docs</a> ·
  <a href="CONTRIBUTING.md">contribute</a>
</p>

plyr.fm is an open-source home for music and other audio, built on the protocol behind Bluesky. sign in with your ATProto identity, upload a track, or settle into someone else's corner of the catalog. tracks, likes, comments, and public playlists are published as records in your personal data server (PDS). private playlists stay private in plyr.fm’s database.

## find your next listen

- **make a queue** — browse artists, albums, tags, and playlists; search with Cmd/Ctrl+K; like a track or add it to a playlist from the player.
- **stay a while** — shuffle, repeat, skip through longer tracks, or let “keep playing” pick more when the queue ends.
- **listen together** — tune into radio or join a jam for synchronized listening. leave a timed comment at the part you came back for.
- **take it with you** — download public tracks and whole albums where the artist allows it, with lossless originals preferred. connect teal.fm for scrobbling.

## put something into the world

upload audio with artwork, tags, and featured artists; arrange it into albums; share a track, playlist, album, or radio embed. AIFF and FLAC uploads get compatible playback renditions, and automatic genre suggestions help with tagging. artists can add support links and offer supporter-gated tracks.

your ATProto identity and public audio records are usable beyond plyr.fm. audio is served through a CDN, with PDS audio mirroring and bulk export available; [the artist guide](https://docs.plyr.fm/artists/) explains publishing, downloads, and leaving the platform. [moderation](https://docs.plyr.fm/moderation/) uses signed ATProto labels, listener preferences, and a review queue.

this is a small, actively evolving project. [STATUS.md](STATUS.md) records current work and known rough edges. you can also **[hear the development notes](https://plyr.fm/u/plyr.fm)** — the project's own artist page carries its [automatically generated development podcast](.github/workflows/status-maintenance.yml).

## under the hood

| piece | what it does | built with |
| --- | --- | --- |
| [next/web](next/web/) | the plyr.fm site: player and queue, discovery, publishing, jams, embeds, link previews | SvelteKit, Svelte 5, Bun; Cloudflare Pages + an edge worker |
| [next/app](next/app/) | the iOS app | Expo / React Native |
| [next/core](next/core/) | shared TypeScript: api client, PDS writes, queue, play accounting, access rules | plain TypeScript |
| [next/backend](next/backend/) | the appview at api.plyr.fm: verified records from the network, XRPC reads, labels, policies, jams | Zig, Neon Postgres, Redis; Fly.io |
| [next/services](next/services/) | audio and image workers, jams coordinator, copyright and image rules, moderation posts | Cloudflare Workers + R2, Zig, Python |

[Pydantic Logfire](https://logfire.pydantic.dev) provides observability. developers can use the [XRPC api](https://docs.plyr.fm/developers/xrpc/) at api.plyr.fm, the [ATProto lexicons](https://docs.plyr.fm/lexicons/), or the [python SDK, CLI and MCP server](next/python/). the old FastAPI app (`backend/`, `frontend/`, `services/`) served plyr.fm until December 13, 2026 and is being retired.

## build with an agent

start at [llms.txt](https://plyr.fm/llms.txt) or the [agent guide](https://docs.plyr.fm/agents/), then the [XRPC reference](https://docs.plyr.fm/developers/xrpc/). the [python SDK and `plyrfm` CLI](https://docs.plyr.fm/developers/python/) read the same api and write uploads, edits, likes and playlists to your own PDS; the read-only [hosted MCP](https://plyrfm.fastmcp.app/mcp) is for finding audio.

## work on plyr.fm

start with the [contributing guide](CONTRIBUTING.md), [local setup](https://docs.plyr.fm/contributing/) and [next/README.md](next/README.md). from `next/`:

```sh
(cd web && bun run dev)          # the site at http://127.0.0.1:5174
(cd backend && just check)       # appview checks
```

coding assistants should read [STATUS.md](STATUS.md) and [AGENTS.md](AGENTS.md); shared skills live in [.agents/skills](.agents/skills), with Claude-compatible symlinks. [the skill catalog](docs/internal/tools/skills.md) explains discovery and usage.

merges to `main` deploy plyr.fm's api; the site deploys from the `check next svelte web` workflow.

## keeping it running

[COSTS.md](COSTS.md) tracks the infrastructure bill and its attribution gaps. some features may eventually be paid to keep the project sustainable; [open an issue](https://tangled.org/zzstoatzz.io/plyr.fm/issues) if you have thoughts.

source and [issues](https://tangled.org/zzstoatzz.io/plyr.fm/issues) are on [Tangled](https://tangled.org/zzstoatzz.io/plyr.fm); pull requests still land on [GitHub](https://github.com/zzstoatzz/plyr.fm). public guides live at [docs.plyr.fm](https://docs.plyr.fm); architecture and runbooks live in [docs/internal](docs/internal/).
