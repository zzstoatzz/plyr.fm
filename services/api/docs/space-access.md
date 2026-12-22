# space access

who may read a gated space is answered in one place, `src/internal/space/access.zig`.
`checkAccess` and supporter downloads both go through its `Decider`; neither
knows how the answer is reached.

## the model

anything gated (a track, an album's tracks, a playlist) lives in a space,
`at://{artist}/space/{SPACE_TYPE_NSID}/{skey}`. the skey is just a name.
the clients use one space per thing sold: a track's own space is named by its
rkey, and an album closed when it's uploaded puts its tracks in one space named by
the album's rkey, so its policies are written once. a track the store also sells
alone keeps its own.

the artist opens a space by writing `fm.plyr.policy` records (lexicon in
`apps/ios/lexicons/policy.json`, collection `<track namespace>.policy`) in their
own repo. each record names the spaces it opens (`spaces`, 1 to 16 uris; older
records carry a single `space`, still read) and one rule. a space can carry any
number of policies; a reader who passes any one of them may read the whole
space. one policy over several spaces is how one purchase opens an album and the
single that shares a track with it. `subject` optionally names the
`fm.plyr.release` (or lone track) the policy sells, by at-uri, for display.

| rule | passes |
| --- | --- |
| `signedIn` | any signed-in account |
| `members` | the listed DIDs (public list, max 512) |
| `supporter` | anyone with a broker-verified `network.attested.payment` to the artist, any amount |
| `purchase` | a verified payment to the artist at or above `amount` in `currency`, whose `entitlements` include this policy record's uri |
| `receipt` (experimental) | a receipt of record type `format`, signed by the store DID `issuer`, for the `good` (at-uri) the artist named or a bundle that grants it; checked by the verifier for that format |

`supporter` and `purchase` take optional `brokers`; absent means the
deployment's `SUPPORT_TRUSTED_BROKERS` (default: Atmosphere Money). payments are
read from the payer's repo and each broker proof is verified, so no single
provider is wired in.

## storefront receipts

The receipt rule is experimental, so it is not a def of the policy lexicon.
Its `$type` is `{namespace}.unspecced.receipt` (`fm.plyr.unspecced.receipt`,
schema in `lexicons/unspecced/receipt.json`), set as the policy's `rule`
through the open union. It can change or go away without a compatibility
promise; `{namespace}.policy#receipt` opens nothing.

`receipt` is how an artist sells through an outside store and has buying there
open the track here. plyr keeps holding the door: the audio stays in the
artist's space, and the store only proves the purchase with a receipt in the
buyer's repo. The artist's policy is the trust anchor. Anyone can run a
storefront and sign receipts, so a receipt counts only when it comes from the
storefront DID the artist's own policy names, for the product it names. That
storefront may belong to someone else, such as a label's shop: naming it is
the artist's consent.

Each kind of store is one verifier in `src/internal/space/providers.zig`,
written and reviewed here, and its id is the rule's `provider`. bazaar (`bazaar.zig`) is the first.
Two env vars gate them:

- `RECEIPT_PROVIDERS`: comma-separated provider ids switched on.
- `RECEIPT_ARTISTS`: comma-separated artist DIDs who may use receipt rules,
  or `*` for everyone. Unset means nobody.

A provider that is off, unknown, or not open to the artist accepts nothing.
The artist read (`getArtist`) lists the providers open to that
artist as `store_providers`, so the app offers only stores that would count.
The shops an artist sells through are their `stores` setting
(`{ provider, shop }`, where `shop` is the account holding the catalog).
plyr honors what a provider's records say and does not make up for what they
leave out: if a store has no way to void a refunded receipt, that receipt
keeps access until the store adds one.

To add a provider:

1. Read its receipt format and list exactly which fields its signature
   covers. Never read a price, merchant or status from an unsigned field.
2. Write a `Verifier` that, given the reader's DID and the rule, finds a
   receipt in the reader's repo (through `Records`) and checks it against the
   rule's issuer and good. Cover it with fixtures from real records and
   a fuzz target, like `attested.zig`.
3. Add it to `providers.builtin`, add a matching `ReceiptProvider` (name and
   checkout link) to `packages/core/src/access/providers.ts`, and switch it on in
   `RECEIPT_PROVIDERS` (and, while piloting it, limit it with `RECEIPT_ARTISTS`).

Atmosphere Money is not a receipt provider: it attests payments, which the
`supporter` and `purchase` rules already read. A store that takes payments
through it still issues its own receipts.

## decision order

1. a space of another type: closed.
2. the space authority (the artist): open, read or write.
3. anyone else writing: closed.
4. plyr's sync account reading: open (its copy is read through this same check).
5. a space where moderation took down everything still in it: closed to everyone
   else. a track is down when it carries the `copyright-violation` label and no
   `allow`; `exclude` only keeps it off feeds. while another of the artist's
   tracks in the space is up, the space stays open and plyr refuses just the
   taken-down one: no page, no playback, no download. a space opens whole, so
   someone let in can still fetch that file from the artist's PDS with their own
   tools, as anyone can for a public track.
6. otherwise the artist's policies naming this exact space uri decide.
7. a space with no policy records falls back to its legacy skey: `signed-in`
   reads as `signedIn`, `supporters` as `supporter`. anything else stays closed.

step 5 is plyr's moderation (`postgres_restrictions.zig`), asked by both
`checkAccess` and download authorize. nothing else private to plyr decides
access: who may read follows from the artist's public policies and the
attested payments both sides hold, so a purchase stays good unless the payment
itself is refunded or revoked. to drop someone from listed access, the artist
edits the `members` list in their policy record.

## syncing space records

**off in production since 2026-12-22**: nothing read the copy, and the syncer's
own checks were most of `checkAccess`. the code and tables stay. to turn it back
on, give `fly.canary.toml` a `space_consumer` process group with
`SPACE_STREAM_HOST` and `SPACE_SYNC_CLIENT_ORIGIN`, and add the group to the
deploy's "is running" step. `getIngestStatus`'s `spaces` numbers stand still
until then.

closed tracks keep their metadata on the public record, so the firehose
ingester indexes them and nothing needs syncing. once metadata itself lives
only in a space (a members-only release, a private playlist), plyr keeps a
copy fed by its space-stream (`services/space-stream`), a Cloudflare
worker that does the host work (`authorizeSpaceSync`, `listWriters`,
`listRepoOps` with the commit MAC) and emits each verified op in order with a
`time_us` cursor.

- `src/internal/space/sync.zig` is the seam: `parseEvent` reads one stream
  event, `Projector.handle` applies it as one `Store` transaction that also
  moves the space's cursor, so a replay from the stored cursor rebuilds the
  copy. `writer` removed drops that repo, `space_deleted` drops the space.
  a write the stream sent without its record only advances the cursor.
- the stream reads as plyr itself, never as a user. plyr manages these
  spaces, so its syncer calls `authorizeSpaceSync` with no delegation token,
  only a client attestation (`src/internal/space/sync_client.zig`) signed
  with `OAUTH_CLIENT_SIGNING_KEY` for the client whose metadata the api
  serves at `SPACE_SYNC_CLIENT_ORIGIN/oauth/space-sync/client-metadata.json`.
  the space's PDS verifies it and asks `checkAccess` with no `repo` and that
  `clientId`; plyr answers read (never write) for its own syncer and no for
  any other anonymous reader.

- `MODE=space_consumer` (`src/internal/space/consumer.zig`) holds one socket
  per plyr space a public track points into, re-listed every minute. it signs
  a fresh attestation per connection, addressed to the space authority's
  PDS, and subscribes to `SPACE_STREAM_HOST` from the space's stored cursor.
  it never renews: when admission runs out the stream closes with 4401 and
  the consumer reconnects with a fresh attestation, which also makes the
  stream pull. a 4404 close drops the space and stops following it.
- the copy is `plyr_index.space_records` with `plyr_index.space_cursors`
  (`postgres_sync_store.zig`), both rebuildable by replaying from cursor 0.

reads of synced rows still go through the access `Decider`, so a stale copy
hides new records but never shows revoked ones. nothing reads the copy yet:
closed tracks keep their metadata public. it is for release-only metadata
and private playlists.
