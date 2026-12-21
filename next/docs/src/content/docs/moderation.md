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

### ai-generated audio

if you publish AI-generated audio, tag it `ai`. tagged tracks are left out of
the latest feed and recommendations unless a listener unhides `ai`, and on
radio they only play on the slop station.

an account that publishes AI-generated audio without tagging it, such as an AI
agent, can get the `ai` label on the account. a person applies it; nothing
applies it automatically. every track from a labeled account is treated as
tagged `ai`, the artist page still lists every track and says the account is
labeled, and nothing is written to the account's own records. the full policy
is in the [terms](/legal/terms/).

## automatic checks

some checks run on new uploads and flag things for review. a few cases that
always end the same way, like a scan matching the uploader's own recording,
are closed by short
[written rules](https://tangled.org/zzstoatzz.io/plyr.fm/blob/main/next/services/moderation/src/plyr_moderation/rules.toml).
everything else waits for a person. rules never apply labels, and any decision
can be undone.
