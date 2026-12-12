# desktop

Keep the GPUI experiment isolated. No web or iOS regressions. Desktop-only
work stays under `next/desktop` and its preview workflow. Import TypeScript
behavior through `@plyr/next-core`. Keep Rust focused on presentation and OS
adapters. Don't change shared APIs to make the prototype easier to build.

If shared behavior needs to change, land it separately with backward-compatible
contracts, tests for existing consumers and verification of the affected web
and iOS flows before desktop depends on it. Block the change on any regression.

Run the checks in README.md and `bun run check:boundaries` from `next/`.
For UI changes, inspect the packaged app with a populated queue and exercise
playback, pause and seek. A running process alone doesn't verify rendering.
