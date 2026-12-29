---
title: "plyr.fm and atproto"
description: "your login, what shows up from other apps, and where a track is kept"
---

plyr.fm is built on [atproto](https://atproto.com). that's why your login works
on other apps too, and why things that happen in those apps can show up here.

## one login

you sign in with an [atmosphere account](https://atproto.com/guides/account-management):
one login that works here, on [Bluesky](https://bsky.app) (a social app), and on
every other app built the same way, like one email address works in any mail app.

no account yet? [create one here](https://plyr.fm/login?create) and you'll come
back signed in. it's hosted by [selfhosted.social](https://selfhosted.social/info),
which is free and community-run. you don't need a Bluesky account, and you don't
need any account to listen.

## what you'll see from other apps

- **follows.** if you follow people on Bluesky, plyr.fm's home page shows you
  their new tracks.
- **posts and listens.** when someone posts a track on Bluesky, or logs a listen
  on [teal.fm](https://teal.fm) (a listening history), the track's page on plyr.fm
  shows it.
- **stores.** if an artist sells in a [store plyr.fm supports](/stores/), people
  who buy a track there can play it here.

## what's in a track

every atmosphere account is hosted on a server, called a PDS. selfhosted.social
is one, Bluesky runs a lot of them, and you can run your own.

when you publish a track, plyr.fm saves two kinds of thing there:

- a **record**: a small piece of JSON with the title, tags, date and so on.
- **blobs**: the files themselves, like the audio and the cover. the record
  points to them.

this is the record for
[a real track](https://pds.ls/at://did:plc:xbtmt2zjwlrfegqvch7fboei/fm.plyr.track/3n5574ihkqk2i):

```json
{
  "$type": "fm.plyr.track",
  "title": "SARAH CLAUSEN & CAROLINE JESALVA",
  "artist": "nate",
  "album": "ELASTIC ARTS HOLIDAY PARTY",
  "tags": ["live"],
  "duration": 2278,
  "fileType": "m4a",
  "audioBlob": {
    "$type": "blob",
    "ref": { "$link": "bafkreigmfaqd4l57prqjtlcx6pl5ehrblcsfkd4kfmdjreqe7i6spztcbm" },
    "mimeType": "audio/x-m4a",
    "size": 38248510
  },
  "createdAt": "2026-12-20T23:41:00.614Z"
}
```

`audioBlob` is the audio: a 38 MB m4a file. likes, comments, albums and playlists
are records too, without the audio.

## what's kept where

| on your PDS | on plyr.fm |
| --- | --- |
| tracks, albums and playlists | play counts |
| audio files up to 100 MB, and covers | bigger audio files, and copies for streaming |
| likes and comments | your queue and most settings |
| your artist profile | moderation reports and decisions |

what's in the first column is public, so any app can read it. two things go in a
[permissioned space](/glossary/#permissioned-space) on your PDS instead: the audio
of a track you limit to some people, and any track or playlist only you can see.

## read more

- [how plyr.fm works](/developers/how-it-works/): the same thing in diagrams,
  for developers.
- [lexicons](/lexicons/): every kind of record plyr.fm uses.
- [atproto.com](https://atproto.com): the protocol itself.
