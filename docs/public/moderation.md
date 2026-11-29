---
title: "moderation"
description: "the labels plyr.fm uses, what each one does, what we post about it, and how to disagree"
---

plyr.fm's moderation decisions come from
[@moderation.plyr.fm](https://bsky.app/profile/moderation.plyr.fm). This page
covers the labels we use, what each one changes on plyr.fm, what we post when
we make a decision, and what to do if you think we got one wrong.

If you'd like to help review reports, see [helping moderate](/moderating).

## labels

A label is a short tag, such as `copyright-violation`, that plyr.fm attaches
to a track or an account and signs. Labels are public. Anyone can read them
with the AT Protocol
[`com.atproto.label.queryLabels`](https://docs.bsky.app/docs/api/com-atproto-label-query-labels)
method or follow them live with `com.atproto.label.subscribeLabels`.

This page describes what plyr.fm does with each label. Other apps that read
our labels can treat them however they like.

We use four labels.

### `sexual` and `porn`

For adult audio. These are
[standard AT Protocol values](https://github.com/bluesky-social/atproto/blob/main/packages/api/definitions/labels.json)
that Bluesky and other apps already know.

- Hidden from the home feed, search and recommendations, unless you turn on
  **sensitive audio** in settings.
- Never played on radio, for anyone. Radio is one stream that everyone
  hears together, so one person's setting can't decide it.
- Still listed on the artist's page and in albums, playlists, likes and your
  queue.
- A link to the track always plays.

See [sensitive content](/sensitive-content) for the settings.

### `copyright-violation`

For audio uploaded without the rights holder's permission. plyr.fm hosts the
audio, so this one doesn't depend on anyone's settings.

- Hidden from the home feed, search, recommendations and radio for everyone.
- Hidden from artist pages, albums, playlists and likes.
- A link to the track still plays. Covers, remixes and an artist's own
  catalogue often match a copyright scan, so we don't break the uploader's
  link over a match.
- Deleting a track from plyr.fm is a separate decision, made by a person.

<span id="ai-generated-audio"></span>

### `ai`, on an account

For an account that publishes AI-generated audio without tagging its tracks
`ai`, such as an AI agent. This label goes on the account. A person applies it;
nothing applies it automatically.

- Every track from the account is treated as tagged `ai`. Those tracks are
  left out of the latest feed and for you, unless you unhide `ai` in the
  hidden-tag filter on the home feed. On radio they only play on the slop
  station.
- The artist page still lists every track, says the account is labeled, and
  links here.
- Nothing is written to the account's own records. The label is stored with
  plyr.fm's labeler.

If you publish AI-generated audio, tag it `ai` (see
[uploading](/artists/#ai-generated-audio)) and your account won't need a label.

## where labels apply

Labels mostly affect the places plyr.fm picks tracks for you: the home feed,
search, recommendations and radio. Places you open yourself, like an artist's
page, an album or a link someone sent you, mostly show what's there.

| where | `sexual`, `porn` | `copyright-violation` |
|---|---|---|
| home feed, search, for you | hidden unless you turn it on | hidden |
| radio | never | never |
| artist page | shown | hidden |
| album, playlist | shown | hidden |
| someone's likes | shown | hidden |
| your queue | shown | hidden |
| a link to the track | plays | plays |
| your own uploads | shown | shown |
| Subsonic browsing | shown | hidden |
| Subsonic shuffle | hidden | hidden |
| listening rooms (jams) | hidden | hidden |

You always see your own uploads, whatever labels they have.

## other decisions

Besides labels, a moderator can make one of two decisions about a track:

- **allow**: keep the track in feeds even though a copyright label or scan
  match would hide it. This is the usual outcome for a cover or a licensed
  remix. It doesn't change the adult-audio settings, which are yours.
- **keep it off feeds**: take the track out of the home feed, search and
  radio without a label. Its own page and link keep working.

## what we post

[@moderation.plyr.fm](https://bsky.app/profile/moderation.plyr.fm) posts each
of these within about ten minutes:

- a label applied, with what it changes and why
- a label removed
- a track kept off feeds

Later decisions about the same track or account are posted as replies to the
first post, so its history reads as one thread.

We don't post reports, copyright scan matches, or reviews that ended with no
action. A report or a scan match isn't a finding, and posting one would point
at an uploader before anyone has checked. Posts never mention the uploader's
handle or the person who reported them.

The account also posts the day's new uploads at 6pm central time, on days
when there are some.

## if you think we got it wrong

Use the report button on the track, or email
[help@plyr.fm](mailto:help@plyr.fm).

Every decision can be undone, and undoing it is recorded and posted like the
original. When we change our minds, one of two things happens:

- we remove the label, because it was wrong
- we keep the label and allow the track anyway, because the match was real
  but the track is fine to have up (often a cover or a remix)

## other apps and copies

plyr.fm can only act on plyr.fm. It doesn't delete anything from your own
account's data, and it can't remove copies held by other AT Protocol apps.
Apps that follow our labels decide for themselves what to do with them.
