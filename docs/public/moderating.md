---
title: "helping moderate"
description: "how to get access to plyr.fm's report queue, and how to work through it"
---

plyr.fm's reports are reviewed by people. If you'd like to be one of them,
this page covers how to get access and what to do once you have it. For what
the labels and decisions mean, see [moderation](/moderation).

## getting access

1. Email [help@plyr.fm](mailto:help@plyr.fm) with the handle of the account
   you'll sign in with and a line or two about why you'd like to help.
2. Nate adds that account as a moderator and replies when it's done.

Access is per account. If you sign in with a different account, you won't see
the queue.

## opening the queue

1. Sign in at [plyr.fm](https://plyr.fm) with the account you sent.
2. Go to [plyr.fm/moderation](https://plyr.fm/moderation).
3. The first time, press **open the queue**. Your account's server asks you to
   let plyr.fm read the queue and record decisions for you. Approve it and
   you'll come back to the queue.

## working through it

The queue lists everything waiting for a person. Show only **reports** (someone
reported it) or only **automatic** flags (a scan or rule found something), and
sort oldest or newest first; the order is remembered. **done** lists what has
been decided, newest first, so a mistake is easy to find and undo.

Each item names who made it and says in one line why it's there: the reason
and note a reporter gave, the recording a scan heard, what the cover check
saw, or the rule that fired.

Open an item to see:

- **why it's here**: who reported it or which check flagged it, with the full
  note or findings
- a play button and a link to the track, album, playlist or profile
- **what happened**: every report, flag and earlier decision, with dates and
  any notes
- whether it's currently allowed or kept off feeds

Each item has its own address, so a link opens straight onto its review.

## written rules

Some cases come up again and again and always end the same way: a scan
matched the uploader's own recording, or the thing reported was deleted. These
are written down as short rules in
[rules.toml](https://github.com/zzstoatzz/plyr.fm/blob/main/next/services/moderation/src/plyr_moderation/rules.toml),
and every ten minutes the rules close the items they fit, before anyone is
alerted. A rule's decision shows in **done** as "by the own work rule", and
can be undone like any other.

A rule can also be on trial. Then the item still waits for you, and its
review says what the rule would have done. When a trial rule keeps getting it
right, it gets switched on.

When no rule fits, the review says so, and the item is yours. Rules never
apply labels, and never touch an item someone put back in the queue.

Your decisions teach the rules too. **Allow** one track and the artists it
matched stop counting as someone else's on that account, so an artist's other
names (a stage name, an alias) are settled once. An account that already
carries the `ai` label isn't sent back to you for uploading a lot.

Before anything no rule fits reaches you, Claude reads it, with the
uploader's other tracks and the decisions people made on items like it. When
it's sure nothing is wrong, it closes the item; that shows in **done** as "by
claude" and can be undone, and an undo is shown to it next time. Otherwise
the item waits for you with what Claude would do and why. Claude never keeps
anything off feeds, allows or labels.

## agents

Under **agents** on the moderation page you can make a key for an agent, such
as Claude Code, so it can read the queue and decide for you. The key is shown
once; copy it and the command to connect Claude Code right away. Anything an
agent decides is recorded as yours, says which key made it, and can be undone.
Remove a key and it stops working at once.

## alerts

When something new comes in, moderation.plyr.fm sends each moderator a direct
message within about ten minutes. It names each item by title and who made it,
says who reported it and why (or what a check found), and links straight to
its review. Items a written rule already closed aren't mentioned.

## deciding

Pick one of these:

- **nothing wrong**: closes the item and changes nothing. Nothing is posted.
- **allow anyway**: keeps a track in feeds even when a copyright match would
  hide it. Use it for covers, licensed remixes, or an artist's own work that
  matched a scan.
- **keep it off feeds**: takes the track out of the home feed, search and
  radio. Its own page and link keep working.

Allow and keep off feeds only apply to tracks, albums and playlists. For a
comment or an account, the only choice in the queue is **nothing wrong**.

You can add a short note with any decision. When you allow a track or keep it
off feeds, the note is posted publicly by
[@moderation.plyr.fm](https://bsky.app/profile/moderation.plyr.fm) as the
reason, so write it for anyone to read and leave out personal details.

A new report on something you closed puts it back in the queue. In **done**,
**change it** lets you undo a decision, or **look at it again** to put the
item back in the queue yourself.

## labels

Labels (`copyright-violation`, `sexual`, `porn`, and `ai` on an account) can't
be applied from the queue yet. If you think something needs one, add a note
saying so and email [help@plyr.fm](mailto:help@plyr.fm).

## if you're unsure

Leave the item open and ask. A wrong decision can be undone, but it's posted
when it's made, so it's better to wait than to guess.
