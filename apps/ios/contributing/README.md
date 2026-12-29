# working on the app

How to change `apps/ios` so the next person, or agent, can build on it. The
rules of the repo are in [AGENTS.md](../../../AGENTS.md) and the client's
boundaries in [apps/ios/AGENTS.md](../AGENTS.md); this folder holds what those
link to.

- [pitfalls.md](pitfalls.md): things that cost real debugging time. Read it
  before a change; add a line when something bites.
- [decisions.md](decisions.md): what is settled for the client. Reviews never
  re-raise a settled item.
- [design.md](design.md): lessons on alignment, hierarchy and density, and
  the mockups-first rule. Read it before any visible change.
- [checks.md](checks.md): every kind of check, what it needs, and how to run
  only the ones a change reaches.

## the loop

Write with the `next-write-ui` skill, finish with `next-unslop`, review with
`next-review` before asking a person to look. They live in
[.agents/skills](../../../.agents/skills/) and are plain Markdown, so any
harness can follow them.

```sh
just check-app
```

## lint

`just check-app` includes a lint pass, [scripts/check-code.mjs](../scripts/check-code.mjs). Every
new convention lands with its rule. A file that breaks a rule for a reason
goes in [scripts/lint-exemptions.json](../scripts/lint-exemptions.json) with
that reason; delete the entry once the file is fixed, and lint fails on an
entry whose file is gone.

| rule | what it keeps true | fix |
| --- | --- | --- |
| `route-boundaries` | files in `app/` don't import `pds`, `jam-connection` or a storage module | move the call into a feature module or hook in `src/` |
| `platform-seams` | native code avoids browser globals and imports platform modules by base name | put browser adapters in `apps/web` |
| `hand-rolled-roles` | tab, combobox, listbox, slider, dialog, menu and similar roles come from one shared control | reuse it, or add the behavior under `src/behaviors/` with its tests |
| `android-roles` | `accessibilityRole` takes only the values Android knows; any other closes the app there. | Use `role`, which both platforms ignore when they don't know it. |
| `comment-length` | comment blocks stay at three lines or fewer | the rationale goes in the PR or a doc |
| `fs-sync` | expo-file-system `copy()`/`move()` (async) are awaited, never fire-and-forget | `await` it or call `copySync()`/`moveSync()` |
| `audio-session` | every playing player keeps the iOS audio session between tracks | create it with `useOutputPlayer()` from `src/audio-output.ts` |
| `input-zoom` | every `TextInput` sizes its text with `inputFontSize()`, and nothing passes a font size to `Field` | use `inputFontSize(theme.scale)` from `controls` |
| `copyable-words` | descriptions, bios and comments people wrote can be long-pressed to select and copy | render them in `Prose` from `src/Text.tsx` (a read-only text view, so any part can be selected) |
