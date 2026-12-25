# how the backend works

## who is trusted for what

| claim | decided by | what the backend keeps |
|---|---|---|
| tracks, albums, playlists, likes, comments, profiles | the signed record in its author's repository | a copy, rebuilt from the repositories |
| which bytes a track is | the CID in the record | a mirror in R2, checked against that CID |
| whether an account is up | its current PDS | the last answer |
| who may hear gated audio | the artist's policy records and verified receipts | a copy, checked live before a refusal |
| moderation labels and decisions | plyr.fm's labeler and operators | an append-only log, never rebuilt |
| plays, queues, settings, terms | plyr.fm | its own tables |

A successful write to Postgres never makes a claim true. R2 is a place to fetch
bytes from, not proof of what they are.

## how a record gets in

1. The ingester follows jetstreams filtered to plyr.fm's collections. An event
   is only a hint that something changed.
2. For each touched record it fetches a `com.atproto.sync.getRecord` proof from
   the author's PDS and checks the signed commit and the path to the record. A
   delete is a proof that the record is absent.
3. If no proof verifies, the whole repository is fetched, verified and
   reconciled. A repository over the size cap is read as
   [collection proofs](collection-proofs.md).
4. The projection and its bookkeeping commit in one transaction. The stream
   cursor moves only after that, so a crash replays instead of skipping.

A repository seen for the first time is read once in full. The cursor is a
`time_us`, so it carries over when the ingester fails over to another host.

Rules the stores keep:

- Replaying the same revision and CID changes nothing. An older revision never
  replaces a newer one, and two different records at one revision are an error.
- Deletes leave a tombstone, so an old event can't bring a record back.
- A malformed record is set aside in `record_rejections` with its CID and
  reason. The rest of the repository still projects.
- A failed or partial fetch never deletes anything.
- Changing what a decoder reads means bumping its projection version, then a
  reconcile. Finish the deploy first, so two decoder versions never write at
  once.

## account availability

An account is hidden only when its current PDS answers `getRepoStatus` with
`deactivated`, `deleted`, `takendown` or `suspended`. A timeout, an error, or
any other status is no evidence and changes nothing. A verified commit counts as
proof that the account is up.

`account_reconciler` leases due accounts from Postgres and checks them. Account
events on the stream only make a check due sooner.

## which name is shown

An artist's name is the `displayName` in their `fm.plyr.actor.profile` record,
then the name they typed on the old plyr.fm (`plyr_catalog.restored_artist_names`,
filled by migration 0080), then their Bluesky name, then their handle.

## fetching from other people's servers

Every request to a PDS or DID host goes through `src/internal/net/`: HTTPS only,
every DNS answer must be a public address, the checked address is the one
dialed, redirects are refused, and responses are size-capped.

## beside the ingester

The ingester process also runs the audio mirror, the duration and waveform
probes, the handle and avatar refresher, the access-record refresh and the label
sync. [Structure](structure.md) says which tables each one writes.

## the api

Reads are XRPC methods under `fm.plyr.unspecced.*`. They answer any origin and
need no sign-in. Notifications, moderation, space access and uploads take a
service JWT that the caller's own PDS signed for that method.

`/health` means the process is up. `/ready` also needs the index. Fly checks `/health`: there is one machine, so failing a check only takes the api away.
