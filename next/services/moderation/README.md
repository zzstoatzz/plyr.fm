# moderation (next's written rules and the moderators' MCP server)

Two things that keep moderation on plyr.fm to the decisions that need a
person, modeled on fastmcp's triage: routine cases are handled by rules that
are written down, and a person sees what needs judgment, each with one line
on what to decide.

## the written rules

[`src/plyr_moderation/rules.toml`](src/plyr_moderation/rules.toml) is the
whole policy: each rule says when it fits, what it does and its mode (`off`,
`dry_run` or `on`). [`rules.py`](src/plyr_moderation/rules.py) holds one
small check per rule name. The runner gives every waiting review one verdict
(`plyr_moderation.rule_verdicts`, migration 0075):

- a rule that is **on** decides, through `plyr_moderation.record_entry()` (the
  api's own write path), recorded as `rule:<name>` with the rule's note. It
  shows in the queue's done tab and can be undone like any decision.
- a rule in **dry run** leaves the item waiting and says what it would do.
- anything no rule fits is handed to a person with what to decide.

Rules never apply labels, and an item a person reopened is never decided by a
rule again. It runs from `.github/workflows/next-herald.yml` every ten
minutes, just before the moderators are messaged, so the message only names
what the rules left for a person.

To change a rule's mode, edit `rules.toml` and merge; the next run uses it.
To add a rule, add its check to `CHECKS` in `rules.py` with a test.

## triage: Claude reads what no rule fits

What no rule fits used to go straight to a person. Now
[`triage.py`](src/plyr_moderation/triage.py) has Claude read it first (once
per review, at most `per_run` a run), beside the uploader's other tracks and
up to 30 decisions people made on items like it: the uploader's own, items
flagged for the same artists, and the latest. A decision a person undid after
triage closed it is marked as such, so the next read learns from it. This is
`scripts/moderation_loop.py` (#672, #683) on next's log.

- a **sure "nothing wrong"** closes the item, recorded as `rule:triage` with
  Claude's reason, undoable like any rule's.
- anything else waits for a person, with Claude's suggestion in the verdict
  box and the moderators' message. Triage never keeps anything off feeds,
  allows or labels: those stay a person's call.

`[triage]` in `rules.toml` sets the mode (`off`, `dry_run` = suggest only,
`on`). It needs `ANTHROPIC_API_KEY`; without it the run skips triage.

People's decisions also close later items by rule: allowing one track
clears the artists it matched for the rest of that account (`allowed_before`,
the stage-name gap `docs/internal/moderation/copyright-detection.md` names),
and an account already carrying the `ai` label isn't asked about again for
upload volume (`labelled_ai`).

## the MCP server

`python -m plyr_moderation serve` (Fly app `plyr-next-moderation-mcp`,
deployed by `.github/workflows/next-moderation.yml`) serves
`https://plyr-next-moderation-mcp.fly.dev/mcp`. Tools: `brief` (start here),
`queue`, `item`, `decide`, `label`, `undo`, `rules`.

It keeps no credential. An agent connects with an **agent key** its moderator
made on plyr.fm/moderation while signed in; every call passes that key
to the api (`fm.plyr.moderation.*`), which records decisions as the moderator,
noting the key's name. Revoking the key there cuts the agent off.

```sh
claude mcp add --transport http plyr-moderation https://plyr-next-moderation-mcp.fly.dev/mcp \
  --header "Authorization: Bearer plyrmod_…"
```

## running it

```sh
uv run --group dev pytest -q                        # TEST_DATABASE_URL for the postgres cases
DATABASE_URL=... uv run python -m plyr_moderation rules --dry-run
uv run python -m plyr_moderation serve              # PLYR_API_URL, PLYR_SITE_URL, PORT
```
