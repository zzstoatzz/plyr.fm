---
title: "Subsonic apps"
description: "listen to plyr.fm in a Subsonic-compatible audio app"
---

plyr.fm answers the Subsonic API, so Subsonic-compatible audio apps can
browse, stream and download plyr.fm's public catalog.

## set up the app

add a server in the app's settings:

| field | value |
| --- | --- |
| server URL | `https://api.plyr.fm` |
| username | anything, or your handle |
| password | anything |

no plyr.fm account or password is needed, and none is checked or kept. apps
add `/rest` themselves, so leave it off the server URL. apps that save a
server through Navidrome's sign-in work too.

to check the server without an app:

```bash
curl 'https://api.plyr.fm/rest/ping.view?f=json&v=1.16.1&c=test&u=x&p=x'
```

## what's in it

the app sees what anyone can hear on plyr.fm without signing in:

- albums, artists, search, shuffle and single tracks
- streaming, and downloads when the artist allows downloads for that track
- artwork for tracks, albums, playlists and artists
- your public playlists, when the username is your handle or DID

tracks for supporters or other people the artist chooses don't appear: you
listen to those signed in on plyr.fm. tracks labeled as sexual content don't appear either, since the
app can't carry your sensitive audio setting.

an empty search (`query=""`) lists the whole catalog, newest first, which is
how offline apps sync it.

## what doesn't work

methods plyr.fm doesn't answer come back as a Subsonic error with code `0`,
not an HTTP error.

- plays aren't counted, and likes, favorites and playlist editing aren't
  available. the app isn't signed in as you.
- genres and folder browsing are empty.
- `stream` ignores `format` and `maxBitRate`.
- album lists come newest first whatever order the app asks for, except
  `random`.
- a track that isn't on an album shows up in search and shuffle, not under
  an artist.
