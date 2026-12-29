# rebuilding the index

`plyr_index` is a copy of public records. If it's lost or wrong, it can be
dropped and read again from everyone's repository. The rest of the database
can't be, so it's what a [backup](../../backup/README.md) is for.

## rehearse it

```sh
just backend rehearse-rebuild postgresql://zig_test:zig_test@127.0.0.1:5435/zig_test
```

That works in a scratch database, never the live one. It drops the index, reads
every account again, checks that no other table changed, and compares the result
with the live site. It lists each kind of difference with its reason and fails
on any without one. Add `--restored NAME` to use a restored backup on the same
Postgres server; its index is dropped, so give it a copy.

## what only plyr.fm knows

| schema | holds |
|---|---|
| `plyr_playback` | plays: `track_metrics`, `play_receipts`, `play_cooldowns`, `app_plays`, and the totals and hours imported from the first plyr.fm (`legacy_play_counts`, `legacy_play_hours`). Also queues and jams |
| `plyr_moderation` | the log, and the decisions and unlisted tracks that come from it or the first plyr.fm (`track_policies`, `list_policies`, `account_label_policies`) |
| `plyr_catalog` | which audio plyr.fm holds a copy of (`track_delivery_origins`, `legacy_audio_copies`), which files each track named while it was public and which of them aren't served now (`track_files`, `cover_files`, `closed_files`), and the files its worker was told to serve (`open_files`), when a track joined a list (`list_member_adds`, `list_first_seen`), and what the first plyr.fm had that records don't: `legacy_track_links`, `legacy_track_tags`, `legacy_album_covers`, `restored_artist_names` |

`track_metrics` can't be added up again from receipts: plays from before
receipts existed are only in the total. A number in an old `/track/123` link must
always point at the same record.

To check a restore: `/track/1667` still opens its track, and an unlisted track
opens from its link but stays out of search.

## what a rebuild doesn't bring back

- accounts whose server is down, or signs with an old key. They return when
  their server does.
- track lengths, waveforms, suggestions and the atlas, until they are measured
  again.
