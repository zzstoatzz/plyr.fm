# Next desktop · GPUI experiment

Keep SvelteKit on web and Expo on mobile. Explore a native GPUI desktop client
for macOS, Windows and Linux, using the web layout as a reference. The current
player runs on macOS only.

## Ownership

| Location | Responsibility |
| --- | --- |
| `next/core` | Portable TypeScript models, API calls and queue rules |
| `next/web` | Browser presentation, audio, persistence and auth adapters |
| `next/app` | Mobile presentation, audio, persistence and auth adapters |
| `next/desktop` | GPUI views, desktop adapters and the bridge to core |
| `next/backend` | Existing Zig appview and service contracts |

No web or iOS regressions. Keep this experiment independent of their builds,
dependencies, release workflows and runtime. Require a separate compatibility
change with web and iOS tests and device checks for any shared contract change.
If a consumer regresses, block adoption until fixed.

## First proof

Run `cargo test --locked --test queue_bridge` in `next/desktop`. A Rust test
drives one long-lived Bun worker through stdin/stdout. The worker holds queue
state in memory. Core decides how to insert a pick, handle a duplicate and
preserve picks when switching albums. Rust reads the result. This exercises
the process boundary only. It does not change the installed preview.

## Desktop preview

The app uses a single-flight queue worker for move, remove, shuffle and restore.
The player sends a compact snapshot of catalog positions with every command,
so a replacement worker can resume without replaying prior edits. The worker
ships in the same bundle as the Rust client. The app still needs Bun locally.
Album switching remains a separate test fixture.

## Before broader distribution

1. Compare a persistent worker with the current per-request Bun launch. Measure
   startup, idle memory and command latency. Test on a clean machine without
   Homebrew. Ship a versioned worker alongside the app if the approach holds.
2. Define a small typed protocol with request IDs, version negotiation, bounded
   messages and deadlines. Test invalid input, stale results, worker exit and
   recovery. Keep IPC off the render thread. Keep credentials out of snapshots.
3. Bind a single queue view to worker snapshots. Route user actions to core
   and playback events back from the audio adapter. Keep only view state in
   Rust. Verify a user pick survives changing albums in the packaged app.
4. Isolate AVPlayer and Apple framework linking. Replace hardcoded Bun and curl
   paths. Prove playback, seeking, queue advance, media keys and clean shutdown
   on each target OS before claiming support. Verify packaged text and artwork
   on each platform. Keep the current macOS preview available during the trial.
