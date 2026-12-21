---
title: "XRPC methods"
description: "what the plyr.fm API answers"
---

plyr.fm answers at `https://api.plyr.fm/xrpc/{method}`. queries are `GET`.
errors come back as JSON with `error` and `message`.

everything under `fm.plyr.unspecced.*` can change without notice.

| method | what it returns |
| --- | --- |
| `fm.plyr.unspecced.getTopTracks` | the most liked tracks over a period |
| `fm.plyr.unspecced.getLatestTracks` | the newest open tracks |
| `fm.plyr.unspecced.getTrack` | one track |
| `fm.plyr.unspecced.getArtist` | one artist |
| `fm.plyr.unspecced.search` | tracks, artists, albums and playlists |

lists take `limit` and `cursor`, and return a `cursor` while there's more.

the full set of method schemas is in
[`next/backend/lexicons`](https://tangled.org/zzstoatzz.io/plyr.fm/tree/main/next/backend/lexicons).
