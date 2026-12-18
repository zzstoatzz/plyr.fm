---
title: "The live album check went red, and why no test caught it first"
---

# The live album check went red, and why no test caught it first

Written December 18, 2026, from the check's runs (50247220949 through
50314500315), logfire `upload.inspect` and `upload.authorize` spans, and the
check's screenshots. Times are UTC.

## Impact

From 07:20 onward every run of `next live album upload` failed the same way:
right after the album started, track 1 read "finish it in upload recovery" and
the album never got past 0 of 10. No artist reported it, but a real artist
would have hit both bugs below.

## Two bugs

1. Stopping an album while a track was writing its record (#3315). `stop()`
   aborted the track partway through publishing. Its record landed, but the
   queue never cleaned up its pending create or its saved transfer. The PDS
   client refuses a new address while a create is pending, so the next album's
   first track was turned away. This only happens when the stop lands within the
   second or two that a track spends publishing.
2. Abandoned uploads filled the upload slots (#3318). The audio worker let an
   account have 12 open uploads. An upload that finished but was never
   published stays open for up to 7 days so its owner can recover it, and it
   kept holding a slot that whole time. Each failed check run left a few of
   these behind, and by 07:37 the live-check account had 12 (two from 12-14, six
   from 12-15, four from 12-18). From then on every new track got a 429, used up
   its retries, and landed in recovery. Bug 1 started the pile-up, and bug 2
   kept every later run red. A real artist with a dozen abandoned tracks (closed
   tabs, a failed album) would have been locked out the same way, for a week,
   without being told why.

## Why the tests didn't catch them

- Core queue tests stopped albums at hand-picked moments: waiting, transferring,
  converting. None stopped one during publishing, the one step where a record
  is already written. There was no test that swept a stop across every step.
- Worker tests checked the 12-slot limit with 12 uploads in flight. They never
  modeled time passing: uploads that finished, were abandoned, and kept their
  slot. The invariant that mattered ("an owner with nothing in flight can
  always start an upload") was never written down, so nothing tested it.
- The fixture browser check (`check:album-upload`) has no stop scenario and
  fakes the worker.
- The live check stops an album, but it only looked for recovery buttons. A
  pending create or a saved transfer doesn't show a button, so the stop step
  passed while leaving the next album broken.
- The live check runs as one long-lived account, so a failed run leaves state
  that the next run inherits. Its cleanup deleted tracks and albums but not
  upload sessions. That is how one timing failure became a permanent red.
- When it failed, the check printed the row text only, and the web album row
  showed "finish it in upload recovery" without the reason (the 429). It took a
  diagnostics PR (#3316) to see what was going on.

## What changed

- Core: stopping an album is swept through 120 steps with conversion both
  immediate and delayed. After each stop the test checks that no track is still
  running, there are no unsettled creates, saved transfers or queued drafts, and
  the next album's first track finishes. Without the fix, the sweep fails within
  a step.
- Worker: there is now a test for the invariant itself. For any number of
  finished, unpublished uploads, a new upload is turned away only when 12 are
  actually in flight. Finished uploads still count toward the byte cap.
- Live check: after stopping, it reads the browser's saved album plan,
  transfers, drafts and pending creates, and fails if any are left. On a stuck
  track it prints them along with console errors.
- Web: a failed album track in recovery shows its reason ("busy · finish it in
  upload recovery").

## Still open

- Abandoned finished uploads still keep their bytes for 7 days, and a fresh
  browser can't see them to cancel them.
- The fixture album check still has no stop scenario, and its worker is still
  faked.
- pds.plyr.fm timed out on sign-ins at 08:33 and 15:45, which made the
  confirming runs skip or fail before they started uploading.
