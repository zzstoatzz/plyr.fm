---
title: "python, CLI and MCP"
description: "the plyrfm SDK and CLI, and the hosted MCP server"
---

## the CLI

```bash
uvx plyrfm tracks list
uvx plyrfm search ambient
uvx plyrfm tracks top --period month
```

reading needs no account. to upload, edit, like or make playlists, make an app
password in your PDS's settings and set:

```bash
export PLYR_HANDLE="you.example.com"
export PLYR_APP_PASSWORD="xxxx-xxxx-xxxx-xxxx"

uvx plyrfm tracks upload song.mp3 "title" -t ambient --image cover.jpg
uvx plyrfm playlists create "night drive" trk_...
```

the CLI writes those records to your own PDS, the same way the plyr.fm app
does, and plyr.fm picks them up within seconds. uploads from the CLI are
public; choose who can listen, or sell, on plyr.fm. it takes mp3, m4a, aac and
wav up to 100 MB, and flac up to 1.5 GB. a flac goes to your PDS as it is, and
plyr.fm makes the mp3 people hear. past 100 MB, or your PDS's own limit, plyr.fm
keeps the only copy of the original.

## the SDK

```bash
uv add plyrfm
```

```python
from plyrfm import PlyrClient

plyr = PlyrClient()
for track in plyr.tracks.list(limit=5):
    print(track.title, track.url)
```

`AsyncPlyrClient` is the same, awaited. see the
[package readme](https://tangled.org/plyr.fm/plyr.fm/tree/main/packages/python/packages/plyrfm).

## MCP

a read-only server for agents: search, tags, tracks, artists, albums,
playlists and likes. it never signs in.

```bash
claude mcp add --transport http plyr-fm https://plyrfm.fastmcp.app/mcp
```

or run it yourself with `uvx plyrfm-mcp`.

source for all three: [python](https://tangled.org/plyr.fm/plyr.fm/tree/main/packages/python).
