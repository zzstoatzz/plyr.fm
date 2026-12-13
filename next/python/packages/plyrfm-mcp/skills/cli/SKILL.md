---
name: cli
description: Use this to change things on plyr.fm (upload, edit or delete tracks, like, playlists, bio) with the plyrfm CLI. The plyr-fm MCP server is read-only.
---

# changing things on plyr.fm with the plyrfm CLI

the person signs in with their own handle and an app password from their
PDS's settings. they set these themselves; never ask for the password:

```bash
export PLYR_HANDLE="their.handle"
export PLYR_APP_PASSWORD="xxxx-xxxx-xxxx-xxxx"
uvx plyrfm me
```

## tracks

```bash
uvx plyrfm tracks upload song.mp3 "title" --album "album" -t ambient -t ai --image cover.jpg
uvx plyrfm tracks update trk_... --title "new title" --tags ambient,ai
uvx plyrfm tracks delete trk_... --yes
uvx plyrfm tracks like trk_...
uvx plyrfm tracks my
```

- mp3, m4a, aac or wav, up to 100 MB. convert anything else first.
- uploads are public; choosing who can listen happens on plyr.fm.
- if you (the agent) made the audio, include the `ai` tag.
- a track can be named by id (`trk_...`), plyr.fm link or AT URI.

## playlists

```bash
uvx plyrfm playlists create "name" trk_... trk_...
uvx plyrfm playlists add-track pls_... trk_...
uvx plyrfm playlists remove-track pls_... trk_...
uvx plyrfm playlists rename pls_... "new name"
uvx plyrfm playlists delete pls_... --yes
```

after a change, read it back (`plyrfm tracks get`, `plyrfm playlists get`).
