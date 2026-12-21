# plyr.fm

Read `STATUS.md` for active work and the scoped `AGENTS.md` beside the code being changed.
Use the root and component justfiles for development commands.

## workflow

- Track work in [Tangled issues](https://tangled.org/plyr.fm/plyr.fm/issues) (`tangled issue -R plyr.fm/plyr.fm`), titled
  `area[/component]: short summary` in lowercase. Pull requests are on GitHub;
  never push directly to main.
- plyr.fm runs on `next/` since 2026-12-13. Title PRs and commits by the area
  they change (`uploads:`, `player:`, `converter:`), never a `next:` prefix.
- There is no staging. Merging to main ships to production (plyr.fm) through
  the deploy workflows in the
  [environment doc](docs/internal/deployment/environments.md). Test locally
  before merging, check the live site after, and never deploy locally.
- For operational work, verify the required service access using
  [agent access](docs/internal/tools/agent-access.md).
- Project skills live in `.agents/skills/`: `onboard` for setup, `change` for
  project work, and `contribute` for external contributors. Work on the next
  client (`next/app`) uses `next-write-ui`, `next-unslop` and `next-review`;
  shipping it to TestFlight or over the air uses `next-ship-ios`.
  Preserve the `.claude/skills/` compatibility links.

## development and checks

The commands for each part of the app are in [next/README.md](next/README.md#develop).

Use `just loq-relax <file>` for justified file-size limit changes; do not edit
`loq.toml` manually or compress code to satisfy it. Migrations use
`just backend migrate "message"` and `just backend migrate-up`.

## constraints

- AT Protocol namespaces come from environment-aware settings; do not hardcode
  NSIDs outside scripts.
- Authentication uses HttpOnly session cookies, never localStorage.
- Keep event-loop work nonblocking. Python and TypeScript require type hints;
  imports stay at the top except to resolve circular dependencies.
- Keep code comments short and specific; design rationale belongs in docs or commits.
- Focusing a text field must never zoom the page on a phone. Every input,
  textarea, select and contenteditable renders at 16px or larger; iOS Safari
  zooms on anything smaller. Do not override the shared floor in
  `next/web/src/app.css` per field, and do not disable viewport scaling to
  hide the zoom. Verify new fields on a phone-sized screen.
- `MODERATION_AUTH_TOKEN` authorizes labeler writes. `MODERATION_BSKY_PASSWORD`
  declares the AT Protocol service and cannot emit labels. Never print either.
