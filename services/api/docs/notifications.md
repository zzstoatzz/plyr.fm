# notifications

The API serves an account's notifications as three XRPC methods on the API
(`api.plyr.fm`), shaped like Grain's and Bluesky's so a notification
client such as noti treats plyr as one more source with no special cases.

| method | kind | does |
|---|---|---|
| `{ns}.notification.listNotifications` | query | newest first, `limit` 1–100 (default 50), keyset `cursor`, plus the account's `seenAt` |
| `{ns}.notification.getUnreadCount` | query | `{count}` after `seenAt` |
| `{ns}.notification.updateSeen` | procedure | `{seenAt}` advances the read watermark |

`{ns}` is the record namespace (`fm.plyr`, or `fm.plyr.dev` locally),
the same rule as `{ns}.upload.authorize`. Lexicons are in
[`lexicons/notification/`](../lexicons/notification/).

## what counts as a notification

Everything here comes from records plyr has proven with their author's server:

- `like`: another account's live like whose subject is one of your live tracks.
- `feature`: another account's live, public track that lists you in `features`.
- `comment`: another account's live comment on one of your live tracks, while
  you take comments (`allowComments` in your settings). It also carries `text`
  and `timestampMs`.
- `share`: a record in another app that links to one of your live tracks, by its
  page address or its AT-URI. It also carries `app` (the start of that app's
  record names, like `app.bsky`), and `text` and `url` when the record has them.
  What someone plays or is playing isn't a share, and neither is a post by
  moderation.plyr.fm.

Your own likes, features, comments and shares are skipped, as are authors whose accounts are
not currently available. Deleting the like, the comment, the share or the track removes the
notification. Each notification is ordered by
its record's `createdAt`, clamped to when plyr indexed it so a future-dated
record cannot pin itself on top. Neither value changes when a repository is
re-verified or the projection is rebuilt, so read state survives both.

`plyr_index.notifications` (migration 0099) is that list, one row per thing
that happened and who it's for, indexed by account and newest first. Triggers
write it in the same transaction as the record, whoever writes the record, so
it is never behind and any server can answer from it. A row holds ids and a
time; words, names and whatever can change underneath (the track taken down,
the author's account gone, comments turned off) are read for the rows on the
page. So a read costs the rows it shows, not everything that ever happened:
with 2M likes, an artist with 55k of them counts unread in 0.4 ms, where
gathering them took 330. It adds nothing we could measure to saving a like.
The table can be dropped and filled again from the records.

`getUnreadCount` stops at 100: show that as "99+".

The only owned state is `plyr_account.notification_seen`: one watermark per
account (migration 0039). `updateSeen` never moves it backwards (two devices
can race) and never past the server clock. `isRead` is `indexedAt <= seenAt`.

## finding shares

The ingester reads the whole network's stream on a thread of its own
(`src/internal/ingest/share_feed.zig`), about 300 events a second, because no
relay can say "records that mention plyr.fm" and still be replayed from a
cursor. Each event gets one look that allocates nothing: 0.5 µs of the 4 µs it
takes to read one, so about 0.1% of a CPU. Only a hit costs more: one proof
from its author's server and one write to `plyr_index.share_records`
(migration 0100), whose trigger adds to the list above.

It can't hold up plyr's own records. A share whose proof can't be had after
three tries is logged and let go. When the database is away it waits, and
`stream.shares.lag_seconds` on the ingester's heartbeat grows. After a restart
it carries on from its checkpoint (`jetstream:shares`), and reading an event
twice changes nothing, so any number of ingesters can run. Shares from before
it first ran aren't in the list.

To take it back: remove `INGEST_SHARE_STREAM_HOSTS`, deploy, then empty
`plyr_index.share_records`.

## auth

Like Tangled's and Grain's notification services, there is no plyr session:
the caller presents a service JWT its own PDS signed
(`com.atproto.server.getServiceAuth`), with

- `aud`: the API's service DID (`SPACE_SERVICE_DID`, e.g.
  `did:web:api.next.plyr.fm`) or that DID with `#plyr_appview`, which the
  did:web document publishes, so a PDS can also proxy the call
  (`atproto-proxy: did:web:api.next.plyr.fm#plyr_appview`);
- `lxm`: the exact method being called;
- `exp` at most five minutes out.

The issuer DID is the recipient. The signature is checked against its current
`#atproto` key, through the same verifier the managed-space
`checkAccess` uses (`src/internal/atproto/service_auth.zig`). OAuth
clients request `rpc:fm.plyr.notification.listNotifications?aud=*` (and the
same for the other two).

The methods exist only when `SPACE_SERVICE_DID` is configured.

## not yet

- playlist adds: list members carry no per-item time, so "added your track"
  has no honest timestamp yet.
- moderation: labelled authors are not filtered here yet.
- the issuer's DID document is resolved per request; cache it if polling
  volume grows.
