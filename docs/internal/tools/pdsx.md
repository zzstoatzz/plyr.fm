---
title: "pdsx"
---

[pdsx](https://github.com/zzstoatzz/pdsx) reads and writes AT Protocol records
from a terminal. `uvx pdsx --help` has every command.

## read

No sign-in needed. `-r` takes a handle or DID:

```bash
uvx pdsx -r did:plc:vs3hnzq2daqbszxlysywzy54 ls fm.plyr.track
uvx pdsx cat at://did:plc:.../fm.plyr.track/3m5a4wg7i352p
```

If the account's server isn't found, name it with `--pds https://...`.

## write

Writes change a real person's repository, and plyr.fm shows the result within
seconds. Use an app password from the environment, and only on accounts you were
told to use:

```bash
uvx pdsx --handle you.example.com --password "$ATPROTO_PASSWORD" \
  update at://did:plc:.../fm.plyr.track/3m5a4wg7i352p title='new title'
```

Record types and their fields are in [lexicons](https://docs.plyr.fm/lexicons/).
For uploads, playlists and likes, [plyrfm](../../../python/README.md) is easier.
