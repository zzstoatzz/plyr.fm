# checks

From the repository root:

```sh
just check-app   # lint, types, unit tests and the checks shared with the site
just ios         # build it and open it in the simulator
```

Look at the change in a simulator or on a device: gestures, audio and lifecycle
only show there. To check that the bundle builds for both platforms, run
`bun run expo export --platform ios --platform android` in `apps/ios`.

`scripts/check-jam-*.cjs` and `scripts/check-personal-queue-coordinator.cjs`
need the local test services. Browser checks for the site live in `apps/web`.
