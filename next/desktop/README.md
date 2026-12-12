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

Home shows the featured artist, latest tracks and monthly chart. Use ⌘K
to search and ⌘B to toggle the sidebar. Radio, atlas and stats open on web.

Choose **sign in** or **library**, enter a handle or DID and check the
provider before approving the macOS authentication session. The preview uses
Next’s native OAuth registration with identity access only. Library shows
up to 50 public likes. There are no private tracks, play reports or PDS writes.
The auth helper stores one session in Keychain. Sign out clears it and the
in-memory queue, then attempts server revocation. If offline, revoke access
at your provider to invalidate the remote grant.

## run

Use a Mac with Xcode, stable Rust and Bun. From `next/` run
`bun install --frozen-lockfile`, then:

```sh
cd desktop
bun install --frozen-lockfile --ignore-scripts
cargo run --locked
```

For a Finder app run `./package.sh` and open `target/plyr.fm.app`. The preview
is ad hoc signed and needs Bun installed via Homebrew or on the launch PATH.
The app bundles the catalog, queue and auth scripts, so it can run outside the checkout.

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
