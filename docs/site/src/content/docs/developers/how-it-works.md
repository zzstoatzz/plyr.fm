---
title: "how plyr.fm works"
description: "the pieces behind plyr.fm, in pictures"
---

your tracks, likes, playlists and comments live in your own account, on
whatever server hosts it (your PDS). plyr.fm reads them from the network,
keeps an index, and plays them back.

```mermaid
flowchart LR
  you([you]) -- "upload, like, comment" --> pds[(your PDS)]
  pds -- "new records" --> net{{the network}}
  net --> plyr["plyr.fm"]
  plyr -- "browse, search, play" --> you
  other([other apps]) -. "can read the same records" .-> net
```

plyr.fm never writes to your account on its own. the app in your browser
writes records straight to your PDS, and plyr.fm sees them a moment later.

## uploading a track

```mermaid
sequenceDiagram
  autonumber
  participant app as plyr.fm app
  participant audio as plyr.fm audio
  participant pds as your PDS
  participant index as plyr.fm index
  app->>audio: the audio file
  audio-->>app: a playable copy (lossless files also get an MP3)
  app->>pds: the track record, with the original file if it fits
  pds-->>index: the new track
  index->>index: check the audio matches, then list it
```

the original goes to your PDS when it's 100 MB or less, and plyr.fm keeps a copy so
it can stream it. a bigger file is kept by plyr.fm, and your record links to it.

## who can listen

every track is open, open to people you choose, or only for you. a closed
track lives in a [permissioned space](/glossary/#permissioned-space) on your
PDS, and your PDS asks plyr.fm who may read it.

```mermaid
flowchart TD
  ask["someone presses play"] --> q1["open to everyone?"]
  q1 -- no --> q2["is it the artist?"]
  q2 -- no --> q3["does one of the artist's rules match?"]
  q3 -- no --> how(["they see how to get in"])
  q1 & q2 & q3 -- yes --> play(["it plays"])
```

the rules are records the artist publishes: anyone signed in, people they name,
people who support them, or people who bought it from a store they connected.
plyr.fm doesn't take payments. a purchase or a payment is proved by a record the
store or payment service writes, and plyr.fm only checks it.

## what plyr.fm runs

```mermaid
flowchart LR
  web["web app"]
  net{{the network}}
  subgraph plyr["plyr.fm"]
    direction TB
    api["api"]
    jams["jams + queue"]
    audio["audio storage"]
    db[(index)]
    ingest["ingester"]
    mod["moderation"]
  end
  web --> api & jams & audio
  api --> db
  net --> ingest --> db
  mod --> db
```

- **api**: answers reads (tracks, artists, search) and checks access.
- **ingester**: follows the network and indexes `fm.plyr.*` records.
- **jams + queue**: keeps your queue in step across devices, and runs jams.
- **audio storage**: streams audio and cover art.
- **moderation**: reports, review and labels. see [moderation](/moderation/).

the index can be rebuilt from the records at any time. the source is in
[`backend`](https://tangled.org/plyr.fm/plyr.fm/tree/main/backend).
