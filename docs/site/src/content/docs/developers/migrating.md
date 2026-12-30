---
title: "moving off the old API"
description: "what replaced each old api.plyr.fm route, and what's gone"
---

on december 13, 2026, plyr.fm moved to a new backend. `api.plyr.fm` now
answers [XRPC methods](/developers/xrpc/) under `/xrpc/`. the old routes
are gone. the ones still in use redirect to their new method, and the rest
return 404.

this page lists what to call instead, based on what scripts and apps were
actually calling in the weeks before the move.

## what changed

- **reads** are XRPC queries: `GET https://api.plyr.fm/xrpc/{method}`. no
  sign-in needed. responses have a new shape, so update your parsing too.
- **tracks are named by AT URI**, like
  `at://did:plc:…/fm.plyr.track/3m…`, not by number. old numeric IDs still
  work in `getTrack?legacyId=`.
- **writes go to the person's own PDS**, not to plyr.fm. uploading, liking,
  commenting and making playlists all mean writing a record to the account's
  repo. plyr.fm sees the new record within seconds.
- **developer tokens are gone.** there's nothing to replace them with on
  plyr.fm's side: sign in with atproto OAuth, or for your own scripts, an app
  password from your PDS. uploading tracks is in
  [uploading from your own app](/developers/uploads/).

## still answering

these old addresses still answer, so links and simple scripts already out in
the world don't break. most redirect to the new method, which answers in the
new shape, so you'll still need to update your parsing. `limit`, `cursor` and
`q` carry over; other parameters are dropped.

| old | now |
| --- | --- |
| `GET /audio/{file_id}` | redirects to the track's audio |
| `GET /tracks/{id}` (numeric) | redirects to `getTrack?legacyId={id}` |
| `GET /tracks/` | redirects to `listTracks` |
| `GET /tracks/by-uri?uri=` | redirects to `getTrack?uri=` |
| `GET /tracks/top` | redirects to `getTrackChart` |
| `GET /tracks/tags` | redirects to `getTags` |
| `GET /tracks/tags/{tag}` | redirects to `listTracks?tag={tag}` |
| `GET /users/{handle}/likes` | redirects to `getActorLikes?actor={handle}` |
| `GET /artists/by-handle/{handle}` | redirects to `getArtist?actor={handle}` |
| `GET /albums/{handle}/{slug}` | redirects to the album's page on plyr.fm (for JSON, use `listAlbums` and `getAlbum`) |
| `GET /search/?q=` | redirects to `search?q=` |
| `GET /health/freshness` | redirects to `getIngestStatus` |
| `GET /radio/state`, `/radio/state.json` | same as `getRadioState` |
| `GET /radio/stations` | same as `getRadioStations` |
| `/tracks/{id}/play` | 410, with a pointer to `recordPlay` |

audio from tracks that were limited to signed-in listeners or supporters on
the old site isn't served this way.

## reading

every method below is under `fm.plyr.unspecced.`, so `getTrack` means
`https://api.plyr.fm/xrpc/fm.plyr.unspecced.getTrack`.

| old route | use |
| --- | --- |
| `GET /tracks/` | `listTracks` (`artistDid`, `tag`, `limit`, `cursor`) |
| `GET /tracks/{id}` | `getTrack?uri=` (or `?legacyId=` for an old number) |
| `GET /tracks/by-uri?uri=` | `getTrack?uri=` |
| `GET /tracks/top` | `getTopTracks?period=` (or `getTrackChart` for full track views) |
| `GET /tracks/tags` | `getTags` |
| `GET /tracks/tags/{tag}` | `listTracks?tag={tag}` |
| `GET /tracks/{id}/comments` | `getTrackComments?uri=` |
| `GET /tracks/{id}/likes` | `getTrackLikes?uri=` |
| `GET /users/{handle}/likes` | `getActorLikes?actor=` (handle or DID) |
| `GET /artists/by-handle/{handle}`, `/artists/{did}` | `getArtist?actor=` (handle or DID) |
| `POST /artists/batch` | `resolveArtists` |
| `GET /artists/{did}/analytics` | `getArtistMetrics?actor=` |
| `GET /albums/{handle}` | `listAlbums?artistDid=` |
| `GET /albums/{handle}/{slug}` | `getAlbum?uri=` (find the URI with `listAlbums` or `search`) |
| `GET /lists/playlists/{id}` | `getPlaylist?uri=` |
| `GET /lists/playlists/by-artist/{did}` | `listPlaylists?ownerDid=` |
| `GET /search/?q=` | `search?q=` (`types=track,artist,album,playlist`) |
| `GET /stats` | `getStats` |
| `GET /health/freshness` | `getIngestStatus` |

to stream a track, take the audio URL from the track (or ask `getPlayback`
for it). don't build `/audio/…` URLs yourself.

to count a play, the old `POST /tracks/{id}/play` is now `recordPlay`, a
`POST` with the track's `uri` and an `occurrence` (a fresh UUID v4 per
play, so a retry isn't counted twice). a player on another site also sends
`listener`, a UUID v4 it keeps for that browser, and no credentials. the
answer isn't readable from another origin, but the play is counted:

```js
fetch(`https://api.plyr.fm/xrpc/fm.plyr.unspecced.recordPlay?${new URLSearchParams({
  uri, occurrence: crypto.randomUUID(), listener,
})}`, { method: 'POST', keepalive: true, credentials: 'omit' });
```

## writing

sign in to the person's PDS, then write the record with
`com.atproto.repo.createRecord`. the record types are on the
[lexicons](/lexicons/) page.

| old route | write this to the PDS |
| --- | --- |
| `POST /tracks/`, `/tracks/uploads/…` | upload the audio with `com.atproto.repo.uploadBlob`, then create an `fm.plyr.track` record with it as `audioBlob` |
| `PATCH /tracks/{id}` | `com.atproto.repo.putRecord` on that `fm.plyr.track` |
| `DELETE /tracks/{id}` | `com.atproto.repo.deleteRecord` |
| `POST`/`DELETE /tracks/{id}/like` | create or delete an `fm.plyr.like` with the track as `subject` |
| `POST /tracks/{id}/comments` | create an `fm.plyr.comment` |
| `POST /albums/`, `/lists/playlists` | create an `fm.plyr.list` |

a minimal track record:

```json
{
  "$type": "fm.plyr.track",
  "title": "night drive",
  "artist": "your name",
  "fileType": "mp3",
  "audioBlob": { "...": "the blob uploadBlob returned" },
  "createdAt": "2026-12-13T12:00:00Z"
}
```

after writing, `awaitRecord?uri=&cid=` waits until plyr.fm has picked the
record up and tells you if it was accepted.

if you use Python, the [`plyrfm` SDK and CLI](/developers/python/) already
do all of this. upgrade to 0.1 or later: versions before it call the old
routes and stop working.

## what's gone

these had no replacement at the move. some may come back in a different
form.

- developer tokens (`/auth/developer-tokens`, `/auth/dev-token/…`) and the
  old sign-in routes under `/auth/`
- the track revisions routes (`/tracks/{id}/revisions`). artists hear and
  restore earlier audio under versions when they edit a track on plyr.fm; there's
  no public route for it.
- shared queue and now-playing sync (`/queue/`, `/now-playing/`)
- `/for-you/`, `/discover/network`, `/preferences/`, `/tracks/liked`,
  `/tracks/me` and the rest of the signed-in-only routes. sign in with OAuth
  and read the account's own records instead.
- the OpenAPI schema (`/openapi.json`, `/docs`). the method schemas live in
  [`services/api/lexicons`](https://tangled.org/plyr.fm/plyr.fm/tree/main/services/api/lexicons).

the Subsonic API (`/rest/…`) is back, signed out: see
[Subsonic apps](/developers/subsonic/). old developer-token passwords aren't
needed any more.

if you depended on something here and can't find a way forward,
[open an issue](https://tangled.org/plyr.fm/plyr.fm/issues).
