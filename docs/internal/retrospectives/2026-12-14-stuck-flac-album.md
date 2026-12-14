---
title: "A FLAC album that never finished converting"
---

# A FLAC album that never finished converting

Written December 14, 2026, from logfire (`plyr-next-*` services), the audio
worker's code and tests, the converter's code, and issue #3226. Times are UTC.

## Impact

One artist (kyefox.com) uploaded an album of FLACs on December 13, the first day
plyr.fm ran on `next/`. Their tracks sat converting for hours. They tried to
stop it and redo the album with MP3s, and the app kept bouncing them back to
the saved album, which wanted the original FLACs. They couldn't start a fresh
album either. They posted about it and filed #3226.

Every conversion anyone tried in that window failed, not only theirs. Theirs
was just the one that people saw. Upload 9ccb34c7 finally published at 01:17:09
on December 14, right after the converter redeployed with the fix.

## Timeline

- 12-02: the converter (`plyr-next-processing`) machine starts. It stays up for
  twelve days.
- 12-11: the audio worker's TLS certificate renews.
- 12-11 onward: every conversion attempt fails its first heartbeat to the worker
  with `TlsInitializationFailed`. The worker re-dispatches until each job runs
  out of attempts. Nothing alerts, because the converter sends nothing to
  logfire and the worker only logs to Cloudflare.
- 12-13 ~07:20: plyr.fm flips to next.
- 12-13: kyefox uploads FLACs, the conversions fail, they try to stop, they get
  stuck.
- 12-14 00:50: nate flags their post. Investigation starts.
- 12-14 01:10–01:17: #3224 merges (converter re-reads TLS trust each job, api
  after an hour). The converter redeploys and kyefox's upload publishes.
- 12-14: #3225 merges: stop an upload or a whole album anywhere, a busy
  converter means wait in line (no retries spent), a cap on how much the worker
  holds at once, the client pipelines conversions, plus a live check that
  uploads 10 FLACs while browsing and playing.
- 12-14: the first live check fails 7 of 10 tracks with "finish the earlier
  upload first". The pipelining in #3225 let two tracks ask the PDS client to
  reserve a record at once, and the PDS client refuses that. #3227 makes tracks
  take turns writing records. The live check then passes: 10 FLACs in 41s, the
  longest main-thread task 379ms.

## Root causes

1. **Zig's `std.http.Client` freezes its clock and trust store at its first TLS
   dial.** Zig 0.17 caches `now` and the CA bundle the first time it connects.
   A long-lived client keeps validating certs against a twelve-day-old clock and
   bundle, so a renewed cert looks invalid. Any long-lived zig HTTP client in
   this repo has to refresh its trust.
2. **Nothing watched the converter.** It logged to stdout only. The worker DO
   logs to Cloudflare observability only. Failed attempts looked like ordinary
   retries, and then like ordinary failures.
3. **The worker counted "couldn't reach the converter" as a failed attempt.**
   An outage burned every job's tries in minutes instead of pausing.
4. **Stopping wasn't a real operation.** There was no stop for a job or an
   album on any surface. The worker refused to cancel a job past `processing`.
   A saved album had no way to let go of the files it wanted.
5. **Sessions never expired.** An upload nobody finished held its bytes and its
   place in the per-account limit forever, so a stuck album blocked new ones.

## What legacy already taught us

floby's album in April and the May and October retros
(`2026-05-10-worker-oom-loop-streaming.md`, `2026-10-17-upload-failures.md`)
had the same lessons:

- test with a real album (legacy had a 10-concurrent-upload test). next had no
  album-sized test until #3225.
- per-account caps with backoff, not failures.
- "nothing observed the worker's death": legacy added absence alerts and a
  reaper. next shipped without either.
- an expired session lost six uploads in October. next had no expiry at all,
  which is the opposite failure.
- the recovery path depended on the thing that was failing.

We rebuilt the pipeline in next and didn't carry those over. The cutover
checklist checked that uploads worked, not that they kept working when a piece
was down.

## What we got wrong during the fix

- #3225's pipelining shipped without a test fake that refuses concurrent
  reservations like the real PDS client. The live check caught it within an
  hour. Test fakes now refuse like the real thing.
- I said LIVE once before the new web build was actually out. The first album
  check ran against the old build.

## Corrective actions

Shipped:

| Change | PR | Evidence |
| --- | --- | --- |
| converter and api refresh TLS trust | #3224 | kyefox's upload published after redeploy |
| stop anywhere, wait-in-line on 429, worker caps, pipelining | #3225 | worker + core tests, live album check |
| tracks take turns writing records | #3227 | core test with a refusing fake PDS, live check 10/10 |
| live album check after web, audio and converter deploys, and daily | #3225 | `.github/workflows/next-live-album-upload.yml` |

Held for nate's go (polish pass):

| Change | Where | Evidence |
| --- | --- | --- |
| converter warnings, errors and usage lines go to logfire, plus an alert on failing attempts | #3228 | zig tests 17/17; alert "next converter failing attempts" |
| an unfinished transfer expires after a day, an unpublished upload after 7 days; expiry publishes instead of deleting if a record already names the audio | worker `upload-session.ts` | new worker tests, fail on old code |
| a converter that never calls back pauses the job with backoff (up to 15 min, 100 tries) instead of spending its attempts | worker `processing-jobs.ts` | new worker test, fails on old code |
| a converter outage during processing backs off (up to 10 min, 160 checks) instead of giving up in minutes | worker `upload-session.ts` | new worker test, fails on old code |
| alarms take the per-session lock, so a long check doesn't block the whole DO | worker `upload-session.ts` | worker tests |
| iOS album no longer shows "processing" forever on a failed track | app `album-uploads.ts` | app tests |
| web album rows say why a track didn't finish | `AlbumUpload.svelte` | web check |
| client converts up to 8 at once (was 4), still under the worker's 12 | core `upload-queue.ts` | core tests |

Still open:

- the worker DO sends nothing to logfire, so a converter that's fully down only
  shows up through the live album check. Worker → logfire is the next step.
- the client writes records, so an album whose session expires mid-way needs
  the person signed in again to finish.
