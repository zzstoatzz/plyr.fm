# status maintenance

On hold: the Monday 14:00 UTC schedule is off. Started by hand, `.tangled/workflows/status.yml` archives old docs/STATUS.md
sections, writes a podcast script about what changed, and opens a pull request.
Merging it is the go-ahead to voice the script: `status-episode.yml` turns the
transcript into audio and publishes it as plyr.fm.

By hand:

```sh
tangled pipeline trigger -R plyr.fm/plyr.fm -r "$(git rev-parse origin/main)" --ref refs/heads/main -w status.yml
```

Inputs (`-i KEY=value`): `SINCE=<ISO time>` for another window, `MODEL=<model>`,
`REPORT_ONLY=true` to print the window report and stop. To voice one again:
`-w status-episode.yml -i EPISODE=.status_history/episodes/<date>.txt`, with
`TITLE` or `TTS_MODEL` to change those, or `DRY_RUN=true` to publish nothing.

## what a run does

1. **window report** (`scripts/status_window.py`, also runnable locally): every
   change merged since the last `chore: status maintenance` commit and whether it
   went live, public posts from plyr.fm and the ones from zzstoatzz.io that
   mention plyr, and the arcs already archived. It is the ground truth for the run.
2. **research** (`.tangled/ci/prompts/status-research.md`): finds the atmosphere
   writing that the window's changes respond to, through the public pub-search MCP
   server, and writes `ecosystem_context.md`. It is its own run so that it always
   finishes before the writer starts, and it lists only what it found: telling
   the writer what to ignore plants it.
3. **writer** (`status-write.md`, with `status-podcast.md` for the episode): edits
   docs/STATUS.md and `.status_history/`, and writes the script.
4. **pull request**: the transcript is committed under `.status_history/episodes/`;
   the report and the context go in the body, so a reviewer can check every claim.

Neither agent may start subagents: a run ends when its turn does, and background
work it waits on is lost. Neither sees a credential other than `ANTHROPIC_API_KEY`.
What they did is in the run's log.

## archival rules

**line count targets**:
- ideal: ~200 lines
- acceptable: 300-450 lines
- maximum: 500 lines (must not exceed)

**what gets archived**:
- content from months BEFORE the current month
- if today is January 2026, December 2025 sections move to `.status_history/2025-12.md`

**how archival works**:
1. CUT the full section from docs/STATUS.md (headers, bullets, everything)
2. APPEND to the appropriate `.status_history/YYYY-MM.md` file
3. REPLACE in docs/STATUS.md with a brief cross-reference

archival means MOVING content, not summarizing. the detailed write-ups are preserved in the archive.
