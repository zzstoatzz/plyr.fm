---
name: plyrfm-cli
description: Change things on plyr.fm with the plyrfm CLI - publish, edit or delete tracks, like, playlists, bio, save a track's audio. Use when someone wants to do more than look; the plyr.fm MCP tools only read.
---

# changing things on plyr.fm with the plyrfm CLI

the person signs in with their own handle and an app password from their
PDS's settings. they set these themselves; never ask for the password and
never put it in a command you show them:

```bash
export PLYR_HANDLE="their.handle"
export PLYR_APP_PASSWORD="xxxx-xxxx-xxxx-xxxx"
uvx plyrfm me
```

reading and saving audio need no sign-in.

## publish a track

```bash
uvx plyrfm tracks upload song.mp3 "title"
uvx plyrfm tracks upload song.mp3 "title" --album "album" -t ambient -t field-recording
uvx plyrfm tracks upload song.wav "title" --image cover.jpg --description "liner notes"
```

- mp3, m4a, aac or wav up to 100 MB, or flac up to 1.5 GB. don't convert a
  flac: the original goes to the user's PDS and plyr.fm makes the mp3. turn
  anything else into flac first (`ffmpeg -i in.aiff out.flac`).
- uploads are public. choosing who can listen, or selling, happens on plyr.fm.
- if you (the agent) made the audio, include the `ai` tag.
- it prints the track's link once plyr.fm has it, usually within seconds.

## change your tracks

```bash
uvx plyrfm tracks my
uvx plyrfm tracks update trk_... --title "new title" --tags ambient,ai
uvx plyrfm tracks update trk_... --album ""        # clears the album
uvx plyrfm tracks delete trk_... --yes
uvx plyrfm tracks like trk_...
uvx plyrfm artists bio "a line about them"
```

a track can be named by id (`trk_...`), plyr.fm link or AT URI.

## playlists

```bash
uvx plyrfm playlists create "name" trk_... trk_...
uvx plyrfm playlists add-track pls_... trk_...
uvx plyrfm playlists remove-track pls_... trk_...
uvx plyrfm playlists rename pls_... "new name"
uvx plyrfm playlists delete pls_... --yes
```

albums are edited on plyr.fm, not here.

## save a track's audio

downloads follow the artist's choice:

```bash
uvx plyrfm tracks download trk_...
uvx plyrfm tracks download https://plyr.fm/track/trk_... -o ~/Music/
```

if the artist turned downloads off, say so; don't look for another way.

## after a change

read it back (`plyrfm tracks get`, `plyrfm playlists get`) before telling the
person it's done.
