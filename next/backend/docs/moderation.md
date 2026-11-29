# moderation

Next's moderation follows prod's goals (`docs/public/moderation.md`) and is
being rebuilt on ROOST's tooling: a slim Osprey worker flags, people decide in
a queue inside next, and a labeler signs the result as `moderation.plyr.fm`.
This page covers the part that exists: the log.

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
track are written to `plyr_index.track_policies` in the same transaction as
the entry (`moderation_write_source = 'moderation_log'`), which is what feeds,
search, radio and stats already read. `allow` lifts copyright de-listing;
`exclude` keeps a track off list surfaces but not off its own page.

Labels, takedowns and indexing exclusions are not in the vocabulary yet. They
join when something on next acts on them.

## who may write

Every method takes the caller's service JWT, minted by their PDS for this
service and this method, like notifications. `actor` is the verified issuer.

| method | who | does |
|---|---|---|
| `fm.plyr.moderation.createReport` (POST) | anyone signed in | `{subject, reasonType, reason?}`; the subject must be a track, comment or account plyr has seen; one per reporter per subject per day (repeats dropped silently), 30 per reporter per hour |
| `fm.plyr.moderation.getQueue` (GET) | operators | open subjects, oldest first, `?limit=` up to 200, `?cursor=` from the last page |
| `fm.plyr.moderation.getSubject` (GET) | operators | every entry for `?subject=` |
| `fm.plyr.moderation.emitEvent` (POST) | operators | `{subject, action, reason?}`; actions limited to decisions, and allow/exclude only on tracks for now |

Writes to one subject (and reports from one reporter) take an advisory lock,
so the newest log entry is always what listeners see.

Operators are the DIDs in `MODERATION_OPERATOR_DIDS`. With none configured,
reports are still accepted and nobody can read them.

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
the current `LABELER_DID` go out. No cursor starts at the newest label; a
cursor past it gets `FutureCursor` and the connection closes. Seqs start past
100000 (migration 0067), above anything prod's labeler served, so a consumer
returning with prod's cursor after the move gets every label next signs.

At boot the api signs, as the current `LABELER_DID`, every label the policy
tables hold that this DID has not (or has since withdrawn): so the moment
`LABELER_DID` becomes moderation.plyr.fm, every active label is re-issued
under it. Those carry no log entry, so the herald posts nothing about them.

Until cutover the labeler signs as the service DID (`did:web:api.next.plyr.fm`),
and `/.well-known/did.json` carries its `#atproto_label` key and an
`#atproto_labeler` service whenever a key is set. A DID points at one labeler,
and `moderation.plyr.fm` still points at prod's, so taking over that identity
is a cutover step: set `LABELER_DID` and `LABELER_SIGNING_KEY` to its values
and repoint its DID document here. When `LABELER_DID` differs from the service
DID, the service DID document leaves the key out.

Not yet: `subscribeLabels`, and an `app.bsky.labeler.service` record that
declares the values to outside apps.

## public posts

[next/services/herald](../../services/herald/README.md) posts every public
action in the log (labels, withdrawn labels, removals from discovery) from
@moderation.plyr.fm within about ten minutes, and once a day lists the new
uploads. Reports and flags are never posted.

## rules

automated flags come from [next/services/osprey](../../services/osprey/README.md):
ROOST's [Osprey](https://github.com/roostorg/osprey) engine running plyr's SML
rules over every track the appview indexes. a rule that matches writes a
`flagged_by_scan` or `flagged_by_rule` event, which opens a review; rules never
hide or label anything themselves. the worker runs on a schedule
(`.github/workflows/next-osprey.yml`) with the writer login, and keeps its
cursor, its scan records and Osprey's entity labels in `plyr_moderation`
(migration 0050).

the first rule is prod's copyright rule: someone else's recording plays through
the upload for about 48 seconds (or fills most of it), and it isn't the
uploader's own catalog. while prod still fingerprints every upload, only audio
next stored itself is scanned here.
