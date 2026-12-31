# moderation: written rules and the moderators' MCP server

> The [Zig worker](../moderation-worker/README.md) runs the scheduled rules. This Python package still serves MCP and supplies comparison fixtures.

Two things that keep moderation on plyr.fm to the decisions that need a
person: routine cases are handled by rules that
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
rule again. The [moderation worker](../moderation-worker/README.md) runs it every ten
minutes, just before the moderators are messaged, so the message only names
what the rules left for a person.

To change a rule's mode, edit `rules.toml`, merge and deploy the worker.
To add a rule, add its check to `CHECKS` in `rules.py` with a test.

## triage: Claude reads what no rule fits

[`triage.py`](src/plyr_moderation/triage.py) has Claude read what no rule fits (once
per review, at most `per_run` a run), beside the uploader's other tracks and
up to 30 decisions people made on items like it: the uploader's own, items
flagged for the same artists, and the latest. A decision a person undid after
triage closed it is marked as such, so the next read learns from it.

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

## other names: MusicBrainz before a person

Artists release under more than one name, and the recording check only knows
the name on the release. Before a scan match is called a copy,
[`aliases.py`](src/plyr_moderation/aliases.py) looks the matched artist up on
MusicBrainz, once per review:

- `known_alias` fits when MusicBrainz ties every matched artist to the
  uploader's own account: the domain that is their verified handle, or their
  Bluesky profile, listed on the artist or on the person behind it.
- a listing that only shares the uploader's name, an artist whose name others
  share, or one with 1,000 or more ListenBrainz listeners (MusicBrainz can be
  edited by anyone) waits for a person, with the link in the verdict. No later
  rule calls it a copy.
- when MusicBrainz doesn't answer, the item waits and the next run asks again.

## the MCP server

`python -m plyr_moderation serve` (Fly app `plyr-next-moderation-mcp`,
deployed by `.tangled/workflows/moderation.yml`) serves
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
