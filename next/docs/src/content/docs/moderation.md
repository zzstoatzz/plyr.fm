---
title: "moderation"
description: "reports and labels on plyr.fm"
---

## reporting

report a track with the flag on its page. a person reads every report.

## labels

plyr.fm labels tracks and accounts as
[@moderation.plyr.fm](https://bsky.app/profile/moderation.plyr.fm). a label can
hide something on plyr.fm. it never deletes anything from your account.

public moderation decisions are posted from that account.

## automatic checks

some checks run on new uploads and flag things for review. a few cases that
always end the same way, like a scan matching the uploader's own recording,
are closed by short
[written rules](https://github.com/zzstoatzz/plyr.fm/blob/main/next/services/moderation/src/plyr_moderation/rules.toml).
everything else waits for a person. rules never apply labels, and any decision
can be undone.
