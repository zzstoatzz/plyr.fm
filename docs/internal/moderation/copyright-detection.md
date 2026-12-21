---
title: "copyright detection"
---

technical documentation for the copyright scanning system.

## how it works

[osprey](../../../services/osprey/README.md) scans uploads with AuDD and turns
the matches into evidence
([`evidence.py`](../../../services/osprey/src/plyr_osprey/evidence.py)). When
evidence of someone else's recording remains it opens a review; a person
decides, and labels are never emitted automatically. The log, the queue and the
labeler are in [moderation](../../../backend/docs/moderation.md).

The rules below were worked out on the retired Python backend's scans, and the
measurements are dated.

## AuDD API

[AuDD](https://audd.io/) is an audio recognition service. we use their enterprise API with `accurate_offsets=1` mode.

### request

```bash
curl -X POST https://enterprise.audd.io/ \
  -F "api_token=YOUR_TOKEN" \
  -F "url=https://r2.plyr.fm/audio/abc123.mp3" \
  -F "accurate_offsets=1"
```

### response format

with `accurate_offsets=1`, AuDD scans the audio in segments and returns groups of matches per offset:

```json
{
  "status": "success",
  "result": [
    {
      "offset": 0,
      "songs": [
        {"artist": "Artist Name", "title": "Song Title", "album": "Album", "isrc": "USRC12345678"}
      ]
    },
    {
      "offset": 180000,
      "songs": [
        {"artist": "Artist Name", "title": "Song Title", "isrc": "USRC12345678"}
      ]
    },
    {
      "offset": 360000,
      "songs": [
        {"artist": "Different Artist", "title": "Other Song"}
      ]
    }
  ]
}
```

**`accurate_offsets=1` does NOT return per-match confidence scores.** the `score` field is absent or unreliable. `highest_score` in our scan response is always 0.

### pricing

see `COSTS.md`; one request is 12 seconds of audio.

## what counts as evidence

AuDD samples the upload every 12 seconds and reports, for each sample, the
reference recordings it resembles and the position inside each one
(`timecode`). It returns no confidence score. A match is cheap: 665 of the
1,092 scans in production on 2026-10-01 carried at least one, and most of
those are original work.

what separates a recording that is present from a coincidence is whether it
**plays through**. When a recording is in the upload, successive samples land
at successive positions in the same reference — the upload offset and the
reference timecode advance together. A coincidental match does not advance: it
is a different song at every sample, or the same reference loop matched at
unrelated positions.

`song_evidence()` counts, per reference recording, the largest set of samples
that stay in step (offset minus timecode within 8 seconds). Measured over
those 665 scans:

| best in-step run | scans |
|---|---|
| 1 sample | 522 |
| 2 | 18 |
| 3 | 7 |
| 4 | 2 |
| 5 | 5 |
| 6 or more | 106 |

the distribution has two humps and almost nothing between them, so the bar is
**4 samples in step** — about 48 seconds of one recording playing through.

one case needs a second rule. A short clip on repeat matches at every sample
but its timecode keeps resetting, so nothing stays in step for long. A
recording matched at 6 or more samples that are at least 80% of all matched
samples is also evidence. Two scans met only this rule on 2026-10-01; it is
tuned on far less data than the in-step rule.

### what the previous rule did

until October 2026 the Rust service flagged when one song was at least N% of
the *matches* (`dominant_match_pct`), or when three songs each matched at
three positions. The denominator was the match count, not the audio, so one
stray match was 1 of 1 = 100%. Of 27 flagged scans, 18 had no recording
playing through at all — several were ten-second test uploads — while 61
tracks that did have one were not flagged.

two other things were wrong at the same time, and are why the numbers above
looked the way they did:

- the deployed threshold was 30%, not the intended 70%. `fly.toml` was
  corrected to `MODERATION_COPYRIGHT_SCORE_THRESHOLD` but the service was not
  redeployed afterwards, so production still carried the old, unread name.
- every flag raised before 2026-06-29 was cleared within five minutes by the
  resolution sync (#1602). Only the 13 listed in the July worklist were
  restored.

### self-matches

an artist's own distributed catalogue matches itself. `is_self_match()`
compares the reference artist with the uploader's handle and display name
(lowercased, alphanumerics only, substring either way, 4+ characters). It is
applied per recording, so one of the uploader's own tracks inside a mix does
not hide the others.

it misses a stage name that shares nothing with the handle or display name.
Those arrive in the queue once: on next, allowing one of them clears those
artists for the rest of the account (`allowed_before` in
`services/moderation/src/plyr_moderation/rules.toml`).

### what evidence is not

a recording being present is not a finding. Covers, remixes, DJ mixes, and
public-domain readings all play through a reference. The flag puts a track in
front of a person; [label policy](label-policy.md) covers what happens next.

### failed scans

a scan that errors is retried by docket (4 attempts, 30 seconds to 10
minutes). If the last attempt fails, a row is stored with
`raw_response.status = "scan_failed"` and a `copyright scan failed` error is
logged. Previously a failure was stored as a clear scan on the first error and
never retried.
