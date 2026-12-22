---
title: "building on plyr.fm"
description: "read the catalog, write records, see how it fits together"
---

public tracks, likes, playlists and comments are records in people's accounts. you
can read them from the network directly, or ask plyr.fm, which keeps an index.

- [how plyr.fm works](/developers/how-it-works/): the pieces, in pictures.
- [quickstart](/developers/quickstart/): one request, no account.
- [authentication](/developers/auth/): acting for someone.
- [XRPC methods](/developers/xrpc/): what plyr.fm answers.
- [python, CLI and MCP](/developers/python/): `plyrfm` and the hosted MCP.
- [lexicons](/lexicons/): the record types.
- [moving off the old API](/developers/migrating/): if you called
  `api.plyr.fm` before december 13, 2026.

plyr.fm doesn't write records for you. to publish a track, like or playlist,
write the record to the person's PDS.
