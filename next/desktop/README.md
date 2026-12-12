# plyr.fm for macOS

An experimental GPUI client for the latest public tracks on Next. Pick a row to
play it. Space toggles playback, left and right seek ten seconds, click the progress bar to seek, and the player
advances to the next track when the current one ends. It starts silent and idle.

GPUI draws the window. AVPlayer streams the audio. A short-lived Bun process
uses the same `@plyr/next-core` API and artwork helpers as the other clients.
A separate Bun worker handles upcoming queue edits through core. Choose
**play next** to move a track, **×** to remove one, or **shuffle** to mix the
remaining tracks. **restore** returns unplayed tracks to feed order, including
removed ones. None of these changes the current track or listening history.

The queue lives in memory. No account, saved state, play reporting, private
tracks, or writes to the PDS.

## run

Use a Mac with Xcode, stable Rust and Bun. From `next/` run
`bun install --frozen-lockfile`, then:

```sh
cd desktop
cargo run --locked
```

For a Finder app run `./package.sh` and open `target/plyr.fm.app`. The preview
is ad hoc signed and needs Bun installed via Homebrew or on the launch PATH.
The app bundles the catalog and queue scripts, so it can run outside the checkout.

Set `PUBLIC_API_URL` and `PUBLIC_NSID_PREFIX` to point at a different Next
environment. Set `PLYR_MUTED=1` for silent playback checks.

## check

```sh
bun test
cargo fmt --check
cargo test --locked
```

## queue bridge

Rust keeps the feed and the last accepted order. Each queue edit sends the
order, current position and feed size to `queue.ts` as a single JSON line.
Only one request runs at a time. The worker reuses core queue operations
without receiving credentials, stream URLs or metadata. A failed edit leaves
the last good order intact. Retry to start a fresh worker.

The Rust worker test exercises the actual player protocol. The separate
`tests/queue_bridge.rs` fixture explores album changes and listener picks,
which the preview does not expose yet. See the [desktop plan](../../docs/plans/2026-12-12-next-desktop.md).
