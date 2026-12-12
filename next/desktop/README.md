# plyr.fm for macOS

An experimental GPUI client for the latest public tracks on Next. Pick a row to
play it. Space toggles playback, left and right seek ten seconds, and the player
advances to the next track when the current one ends. It starts silent and idle.

GPUI draws the window. AVPlayer streams the audio. A short-lived Bun process
uses the same `@plyr/next-core` API and artwork helpers as the other clients.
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
The app bundles the catalog script, so it can run outside the checkout.

Set `PUBLIC_API_URL` and `PUBLIC_NSID_PREFIX` to point at a different Next
environment. Set `PLYR_MUTED=1` for silent playback checks.

## check

```sh
bun test
cargo fmt --check
cargo test --locked
```

## shared queue experiment

`cargo test --locked --test queue_bridge` starts one Bun process and sends
queue commands from Rust. The test worker imports the real queue functions from
`@plyr/next-core`. It is a fixture for trusted test inputs only. The packaged
app still uses the original in-memory Rust selection and short-lived catalog
processes. See the [desktop plan](../../docs/plans/2026-12-12-next-desktop.md).
