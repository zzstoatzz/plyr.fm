# tables a replay can't rebuild

Most of `plyr_index` can be rebuilt from people's repositories. These rows
can't: they were imported once from the first version of plyr.fm, whose
database is gone. Keep them with every database backup.

| table | holds |
|---|---|
| `legacy_track_links` | the number in an old `/track/123` link → the track's record. A number must always point at the same record |
| `track_policies`, where `access_write_source = 'legacy_import'` | tracks set to unlisted, which their records don't say |
| `legacy_play_counts` | imported play totals. `track_metrics.play_count` includes them |
| `legacy_audio_copies` | the audio of tracks whose record names `api.plyr.fm/audio/{file_id}` and carries no blob, copied under its CID. Playback and that route use the copy |

To check them after a restore: `/track/1667` still opens its track, and an
unlisted track opens from its link but stays out of search.

`plyr_index.list_member_adds`, the moderation log, plays, preferences, queues
and accepted terms aren't in anyone's repository either. [Structure](structure.md)
names the writer of each.
