# osprey: rules that flag uploads

> These are the original scan rules and comparison fixtures. The [Zig worker](../moderation-worker/README.md) runs the active checks directly.

[Osprey](https://github.com/roostorg/osprey), ROOST's rules engine, running
plyr's rules over the tracks plyr.fm indexes. Matches become review flags in the
moderation log (`plyr_moderation.events`), where they show up in the queue at
plyr.fm/moderation. A rule only flags; a person decides.

It is Osprey's own worker and SML, with a plugin here for input, UDFs and
output, and without its Kafka, Druid and UI stack.

## how it fits

```
plyr_index.track_records ──▶ TrackInputStream ──▶ Osprey RulesSink ──▶ ModerationLogSink ──▶ plyr_moderation.events
   (indexed tracks)          (cursor in            (rules/*.sml +        (flags, scan record      (the review queue)
                              rule_cursors)         plyr UDFs)            and cursor, one txn)
```

- **input** (`src/plyr_osprey/tracks.py`): walks indexed tracks in
  `(ready_at_us, record_uri)` order, so edits come round again. A track's audio
  is the address plyr.fm plays: its verified copy of the record's blob, else the
  record's `audioUrl`. A record written straight to a PDS (blob only) is ready
  when that copy lands, so it comes round then. A first run starts from now,
  not the whole catalog.
- **covers** (same file): a second walk, with its own cursor, over the cover
  art of tracks (`imageUrl`) and albums/playlists (`imageBlob`), however the
  record was written. A cover is checked where plyr.fm shows it: a PDS blob at
  the cover worker, which checks it against its CID.
- **holds** (same file): tracks held for scan budget come round again, before
  anything new, once their day has turned over.
- **rules** (`rules/`): `rules/main.sml` includes the rest, and `rules/rules/index.sml` decides what applies to a record;
  `copyright.sml` pays for a scan from the uploader's budget, or holds
  the track; `fingerprint.sml` is the "plays through" copyright rule;
  `volume.sml` flags an account (once at 20, 100 and 500 new tracks in
  a day, not per track; a track counts once, when the worker first sees it,
  and only if its record was made in the day before, so a reconcile,
  reprojection or backfill isn't a burst: `plyr_moderation.uploads`); `cover.sml` flags a cover that breaks plyr's
  image policy.
- **UDFs** (`src/plyr_osprey/udfs.py`): `RecordingsPlayingThrough` fingerprints
  audio with AuDD and applies
  the evidence bar (`evidence.py`); `ImagePolicyViolations` asks
  Claude about a cover with the image policy prompt (`image_scan.py`); `FlagForReview` is the effect a
  matched rule leaves; `UrlHost` is a helper.
- **output**: the flags for a track, its scan record and the cursor are written
  in one transaction. A failed scan isn't recorded as clean: the run stops and
  retries that track next time, and passes over it after 3 failures.
- **entity labels**: Osprey requires a labels service; `entity_labels.py` keeps
  them in `plyr_moderation.osprey_entity_labels`. No rule uses them yet.

## scan budget

A scan spends the uploader's `scan_seconds` quota (`plyr_quota`, backend
migration 0064; `src/plyr_osprey/budget.py`): the file's length as ffprobe
measures it (never the record's claim, which is the uploader's to write),
capped at three hours, from a daily allowance by tier (`new` an hour, `established` six
hours once five scans came back clean and none flagged, `unmetered` for an
operator's grant), within a ceiling for everyone together (30 hours a day).
Out of budget, the track is held (`plyr_moderation.scan_holds`): it plays from
its artist's page and its own link, but feeds, search, radio and charts leave
it out until it is scanned. A failed scan gives its budget back.

AuDD bills one request per 12 seconds it hears, so a long file is sampled
(`fingerprint.ScanPlan`): up to 10 minutes every chunk, up to 30 minutes one in
two, past that one in three, and never more chunks than were paid for. Sampled,
three samples in step count as playing through, where four successive chunks
do otherwise, so a recording has to play for about 60 seconds (one in two) or
85 (one in three) to be flagged, against 48 unsampled. A file ffprobe can't
measure is charged its claimed length or ten minutes, whichever is more, and
heard in full up to three hours. Self-tagging a track `ai`
changes none of this: it is a disclosure, never an exemption.

Limits live in the tables (`plyr_quota.meters`, `allowances`,
`account_tiers`), not here.

## running it

`scripts/setup` fetches Osprey at the pinned commit and installs this plugin
into its environment. `scripts/test` runs the tests (set `TEST_DATABASE_URL`
for the Postgres round trip). `scripts/run` runs the worker:

| env | |
| --- | --- |
| `DATABASE_URL` | Postgres (the writer login) |
| `AUDD_API_TOKEN` | AuDD, for fingerprinting |
| `ANTHROPIC_API_KEY` | the cover check |
| `OSPREY_DRAIN_ONCE` | `true` stops once caught up |
| `OSPREY_POLL_SECONDS` | otherwise, the wait when caught up (default 30) |
| `OSPREY_START_AT_US` | where the tracks walk's first run starts (default now) |
| `OSPREY_COVERS_START_AT_US` | where the covers walk's first run starts (default now) |
| `LIST_COLLECTION_NSID` | albums and playlists, for their covers (default `fm.plyr.list`) |

In production the [moderation worker](../moderation-worker/README.md) runs it
every 10 minutes with `OSPREY_DRAIN_ONCE=true`.

## what gets scanned

`rules/rules/index.sml` scans audio in plyr.fm's own store (`plyr-next-audio`):
uploads, and its copies of blobs from records written straight to a PDS. Audio
hosted anywhere else is scanned where it is, once, when the worker first meets
the track. Tracks it already knows aren't, even when they are indexed again, nor
are old uploads in the first plyr.fm's store, which it scanned itself. A link
that can't be scanned is passed over at once, so it can't hold up other tracks.

Whatever is passed over without a scan opens a review (`rule:unscanned`), once
per record, that only a person closes. It stays in feeds meanwhile.
