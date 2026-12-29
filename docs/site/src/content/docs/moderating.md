---
title: "helping moderate"
description: "how to get access to plyr.fm's report queue, and how to work through it"
---

this page is for people reviewing plyr.fm's reports. for what labels and
decisions mean to everyone else, see [moderation](/moderation/).

## getting access

email [help@plyr.fm](mailto:help@plyr.fm) with your plyr.fm handle and why you'd
like to help. nate adds that account and replies when it's done.

then sign in and go to [plyr.fm/moderation](https://plyr.fm/moderation). the
first time, press **open the queue** and approve the extra permission.

## the queue

**waiting** holds items that need review: **reports** from people, and
**automatic** flags from a scan or an upload rule. **done** holds decided
items.

open an item to see why it's there, play or open it, and read earlier
reports and decisions about it.

## deciding

| choice | what it does |
| --- | --- |
| **nothing wrong** | closes the item and changes nothing |
| **allow anyway** | keeps a track in feeds even if it matches a recording, such as a cover, a licensed remix or the artist's own work |
| **keep it off feeds** | takes it out of home, search and radio. its page still works |

comments and accounts only get **nothing wrong**.

you can add a note. if you allow something or keep it off feeds, the decision
and your note are posted publicly by
[@moderation.plyr.fm](https://bsky.app/profile/moderation.plyr.fm), so leave
out personal details.

to change a decision, open it in **done**. **undo the decision** reverses it.
**look at it again** puts the item back in the queue.

if you're unsure, leave the item open and ask at
[help@plyr.fm](mailto:help@plyr.fm).

## labels

you can't apply labels (`copyright-violation`, `sexual`, `porn`, or `ai` on an
account) from the queue yet. email [help@plyr.fm](mailto:help@plyr.fm) if
something needs one.

## what gets closed for you

every ten minutes, [written rules](https://tangled.org/plyr.fm/plyr.fm/blob/main/services/moderation/src/plyr_moderation/rules.toml)
close routine items, such as a scan that matched the uploader's own recording.
Claude reads what's left and closes an item only when it's sure nothing is
wrong. everything else stays in **waiting**, sometimes with a suggestion.

neither applies labels, and Claude never keeps anything off feeds. if one of them
got it wrong, find the item in **done** and put it back. rules won't decide it
again.

when you allow a track, later matches to the same artist on that account are
closed too.

## alerts

when a new item needs review, moderation.plyr.fm sends you a direct message on
[Bluesky](https://bsky.app) with a link to it, usually within ten minutes.

each morning it also tells you how many items still need review, and what was
closed automatically since the day before and why.

## using an agent

under **agents**, make a key to let an agent such as Claude Code read the queue,
decide and apply labels as you. copy the key when you make it, because it's
shown once. each decision says which key made it. removing the key cuts the
agent off.
