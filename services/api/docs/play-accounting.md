# plays and totals

## what counts

A play counts after 30 seconds of listening, or half the track if that is
shorter. Only time the audio actually advanced counts: pauses, stalls and seeks
earn nothing. Repeat-one starts a new play each time round. Radio and embeds
count the same way.

The model is shared by the site and the app in `packages/core`. It gives each play a
UUID when the track loads.

## how it is recorded

1. The client saves the qualified play on the device, then calls
   `fm.plyr.unspecced.recordPlay` with the track's AT-URI, the UUID and a random
   listener key. The key has nothing to do with sign-in.
2. One database function checks the UUID, the track's policy and a cooldown per
   listener and track (the track's length, between 30 seconds and an hour), then
   adds to the count and keeps a receipt, all in one transaction.
3. A retry with the same UUID gets the first answer back. Unsent plays retry
   with backoff and are dropped after 24 hours.

| table (`plyr_playback`) | holds |
|---|---|
| `play_receipts` | one row per play, counted or not. Kept forever, because pruning it would let old retries count again |
| `play_cooldowns` | hashed listener key and track, until it expires |
| `track_metrics` | the totals pages read |
| `app_plays` | counted plays per day from the iPhone app, the site on a phone, the site on a computer, and everything else |

Receipts hold no listener key and no account, and `app_plays` is only totals:
the app comes from the request's user agent and origin, which aren't kept with
the play. Crawlers, development builds and the check after each deploy aren't
in it. The stats page shows its shares, never its counts.

The cooldown stops accidental repeats, not someone minting new keys.

## site totals

`fm.plyr.unspecced.getStats` counts what the public catalog shows: tracks that
are live, listed and on available accounts, minus excluded and
copyright-labelled ones.

- **artists**: distinct owners of those tracks
- **duration**: their combined length, not hours listened
- **plays**: their counts, including the totals imported from the first version

A snapshot is cached for a minute per API process. If the index is down it
answers 503, never zero.
