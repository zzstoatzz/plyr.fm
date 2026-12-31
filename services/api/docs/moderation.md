# moderation

Moderation follows the goals in [the public guide](../../../docs/site/src/content/docs/moderation.md)
and is built on ROOST's tooling: a slim Osprey worker flags, people decide in
a queue inside plyr.fm, and a labeler signs the result as `moderation.plyr.fm`.
This page covers the log, the labels and who may write them.

## the log

`plyr_moderation.events` (migration 0048) is append-only operational state
the API owns. A replay of the network cannot rebuild it, so it is never
truncated. Each entry names a subject (a record's AT URI or an account DID),
an action, and an actor.

| action | opens review | closes review | projects |
|---|---|---|---|
| `reported` | yes | | |
| `flagged_by_scan` | yes | | |
| `flagged_by_rule` | yes | | |
| `acknowledged` | | yes | |
| `override_allow` | | yes | `moderation_decision = 'allow'` |
| `override_exclude` | | yes | `moderation_decision = 'exclude'` |
| `override_clear` | | | clears the decision |

A subject is in the queue when its newest opening entry has no closing entry
after it, so a new report on an acknowledged track reopens it. Decisions on a
track are written to `plyr_moderation.track_policies` in the same transaction as
the entry (`moderation_write_source = 'moderation_log'`), which is what feeds,
search, radio and stats already read. `allow` lifts copyright de-listing;
`exclude` keeps
it off feeds, search, radio and its artist's page, while its own page, playback
and play counts carry on. Only the copyright label takes the link down.

## how long a removal takes to show

A track's page and its playback read the database every time, so a deletion, a
copyright label or a switch to private counts there at once. Lists that are the
same for everyone are answered from a copy each server keeps in memory
(`public_lists.zig`, `radio/memory.zig`), so a track can stay listed a little
longer:

| where | longest |
|---|---|
| radio, charts, suggestions | about 5 seconds |
| other track lists on home and tag pages, playlists | about 40 seconds |

While the database can't answer, a copy stays up for 5 minutes past its time.
An artist's own page is never a copy, nor is a person's own playlists. A copy
holds what the list shows (title, artist, cover), never the audio.
Charts and suggestions are kept longer than that, but every few seconds the
tracks in them are looked up and any that are gone are taken out.
`LIST_TTL_SECONDS` sets the rest: 20 in production.

## who may write

Every method takes the caller's service JWT, minted by their PDS for this
service and this method, like notifications. `actor` is the verified issuer.

| method | who | does |
|---|---|---|
| `fm.plyr.moderation.createReport` (POST) | anyone signed in | `{subject, reasonType, reason?}`; the subject must be a track, comment or account plyr has seen; one per reporter per subject per day (repeats dropped silently), 30 per reporter per hour |
| `fm.plyr.moderation.getQueue` (GET) | operators or group members | open subjects, oldest first, `?limit=` up to 200, `?cursor=` from the last page |
| `fm.plyr.moderation.getSubject` (GET) | operators or group members | every entry for `?subject=` |
| `fm.plyr.moderation.emitEvent` (POST) | operators or group members | `{subject, action, reason?}`; actions limited to decisions, and allow/exclude only on tracks, albums and playlists |

Writes to one subject (and reports from one reporter) take an advisory lock,
so the newest log entry is always what listeners see.

Operators are the DIDs in `MODERATION_OPERATOR_DIDS`. They retain access
during group outages. Anyone can still report without a group proof.

### admitting moderators

Use a dedicated approval-only Atmosphere Group. On group-host 0.12.0, sign
in as the founder with atgrp and grant the built-in member role only this
additional permission. Keep member as the only default role.

```sh
atgrp role grant "$MODERATION_GROUP_DID" member --permissions 'space:org.atgrp.members?skey=self&collection=org.atgrp.membership&action=create' --can-assign member
```

The host owns requests and memberships. Back it up separately. Its group
page handles requests, approvals and denials. A member can admit a waiting
applicant as a member, without assigning admin or ejecting anyone. Admins
can eject a member. Removing the grant suspends peer approvals and ordinary
members’ queue access. Never enable open joining.

Set the API’s `MODERATION_GROUP_HOST` (HTTPS origin), `MODERATION_GROUP_HOST_DID`
(service DID) and `MODERATION_GROUP_DID` (group DID) together. Then build
web with `PUBLIC_MODERATION_GROUP_URL` (the host’s /g/handle page) and
`PUBLIC_MODERATION_GROUP_HOST_DID` (same service DID). Allow cached OAuth
metadata to refresh before testing consent. Publish the docs last.

For each queue read or decision the client obtains another service token for
`org.atgrp.listJoinRequests` on that host. The API verifies issuer, audience
and method, asks for one request in the configured group and discards the
page. Only someone with the current admit permission can list requests.
No group session or membership cache is kept. An outage denies group access.
The [worker](../../moderation-worker/README.md#group-notifications) privately
messages current members about pending requests and welcomes new members.
Keys and queue, daily and upload alerts stay restricted to configured operators.
Keep group members out of both fixed lists so removal takes effect immediately.

Run `scripts/test_moderation_group.py` with the binaries listed in its header
to exercise admissions and revocation against a local group host.

`reasonType` is one of `copyright`, `sexual`, `spam`, `harassment`,
`impersonation`, `other`.

## labels

An operator decision can also be a label (`label_applied` / `label_negated`,
with a `value`). Tracks take `copyright-violation`, `sexual` and `porn`;
accounts take `ai`. The API signs each one as a `com.atproto.label.defs#label`
with the secp256k1 key in `LABELER_SIGNING_KEY` (64 hex chars) and writes it
to `plyr_moderation.labels` in the same transaction as the log entry, then
projects it onto `track_policies.operator_labels` /
`account_label_policies`, the tables feeds already read.

Labels are public at `com.atproto.label.queryLabels` (seq order, cursor is
the last seq; `uriPatterns` are exact or end in `*`). A negation is a new
label with `neg: true`; earlier labels are never rewritten.

They also stream at `com.atproto.label.subscribeLabels` (src/api/label_stream.zig),
which is how Bluesky's appview follows a labeler: one `#labels` frame per
label, in seq order, polled from the table every ~2s. Only labels signed as
the current `LABELER_DID` go out. No cursor replays every label from the
start (Bluesky's appview has reconnected without one and skipped labels); a
cursor past the newest gets `FutureCursor` and the connection closes. Seqs start past
100000 (migration 0067), above anything the previous labeler served, so a
consumer returning with an old cursor gets every label.

At boot the api signs, as the current `LABELER_DID`, every label the policy
tables hold that this DID has not (or has since withdrawn): so the moment
`LABELER_DID` becomes moderation.plyr.fm, every active label is re-issued
under it. Those carry no log entry, so the herald posts nothing about them.

The labeler signs as `moderation.plyr.fm` (`LABELER_DID` in
`fly.canary.toml`). Its PLC document carries the API's `#atproto_label` key and
points its `#atproto_labeler` service at `https://api.plyr.fm`, which is
where Bluesky and other apps read its labels. Only the account can change that
document: plyr.fm/moderation/labeler signs in as moderation.plyr.fm with
the `identity:*` permission, has Bluesky email the account a code, and signs
and submits the change with it, keeping the rest of the document as it is.

With `LABELER_DID` unset the labeler signs as the service DID
(`did:web:api.next.plyr.fm`), whose `/.well-known/did.json` then carries the
key and an `#atproto_labeler` service. When `LABELER_DID` differs from the
service DID, the service DID document leaves the key out.

## public posts

[The moderation worker](../../moderation-worker/README.md) posts every public
action in the log (labels, withdrawn labels, removals from discovery) from
@moderation.plyr.fm within about ten minutes, and once a day lists the new
uploads. Reports and flags are never posted.

## rules

[The Zig scanner](../../moderation-worker/src/scan.zig) checks new audio,
cover images and upload volume. It opens reviews with `flagged_by_scan`
or `flagged_by_rule`. The [ordered policy](../../moderation-worker/src/rules.json)
decides obvious cases and leaves suggestions for the rest. The worker keeps
scan records and cursors in `plyr_moderation`. It never issues labels.

the copyright rule flags someone else's recording that plays through the upload
for about 48 seconds, or fills most of it, and isn't the uploader's own catalog.
see [copyright detection](../../../docs/internal/moderation/copyright-detection.md).
