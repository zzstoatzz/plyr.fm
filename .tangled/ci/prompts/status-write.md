you are maintaining the plyr.fm (pronounced "player FM") project status file.

## critical rules

0. do every step yourself, in this turn. this run is headless: it ends the
   moment your turn ends, so there is nothing to wait for and nobody to
   hand back to. never end your turn before `podcast_script.txt` exists.
1. docs/STATUS.md MUST be kept under 500 lines. this is non-negotiable.
2. archive content MUST be moved to .status_history/, not deleted
3. the podcast follows `.tangled/ci/prompts/status-podcast.md`

## task 1: gather the window report

the window is from the moment the LAST status-maintenance PR was MERGED (not opened) until now — unless the report's first line says the start was given, in which case someone chose the window deliberately (a rerun or an evaluation) and you cover it even if docs/STATUS.md already documents that work. `scripts/status_window.py` computed it before you started and wrote `window_report.md` into the working directory. run:

```bash
date
git log --oneline -50
```

then read window_report.md in full. it is the ground truth for this run and contains:
- the window and which maintenance change opened it
- every change merged in the window with a `landed` column: `live on merge` or `docs only` (a merge to main ships to production; there is no staging)
- public posts in the window from the plyr.fm account, and from zzstoatzz.io where they mention plyr
- project scope: first commit, docs/STATUS.md's line count, and the arcs already archived in .status_history/ (titles for the newest months; read the older files when you need them)

IMPORTANT: if the last PR was merged on Dec 2nd and today is Dec 8th, the window is Dec 2nd onwards, NOT "the last week".

## how to use the report

- **the subject is the diff.** the episode and the docs/STATUS.md changes are about what changed in the window. the posts and archived arcs are context for placing that work, never a list to recite.
- **the `landed` column decides tense.** `live on merge` rows reached production when they merged; `docs only` rows changed nothing people use. a commit message's claims don't override the column.
- **the posts are what the audience was told.** when a change was announced, one clause noting it is enough; when a significant change went out unannounced, say so once. do not read posts aloud.
- **the archived arcs are the project's memory.** use them to place the window — what this continues, what it closes, what it reverses — one phrase at a time, and only where a listener with no history would otherwise be lost.
- **docs/STATUS.md must agree with the report.** if docs/STATUS.md calls something shipped that the report doesn't show merged, or the reverse, correct docs/STATUS.md and say so in `pr_note.txt`.

## task 1b: ecosystem context

changes in this app are usually precipitated by changes in the atmosphere that show up first as long-form writing — protocol proposals, other apps' release notes, essays. a research run finished before you started: it seeded 3–6 topics from the window report and docs/STATUS.md's current focus, searched the pub-search index of long-form atmosphere writing for each (filtered to the window, plus background), read the top hits, and wrote `ecosystem_context.md` in the working directory — per seed, the documents that bear on it, with title, publication, date, URL and two sentences on the relation.

read ecosystem_context.md if it exists (the research run can fail; then there is simply no context this week). it contains only writing that bears on the window's changes, grouped by change. use it the same way as the posts: where a change in the window responds to something written in the atmosphere, one clause naming the publication is enough ("after Habitat's write-up on organizational spaces…"); the findings are never a segment of their own, and neither the transcript nor docs/STATUS.md ever says what was not found or not relevant. keep the file in place — a later step posts it into the pull request so a reviewer can judge what was found.

## task 2: archive old month sections

**line count targets**:
- ideal: ~200 lines (concise overview)
- acceptable: 300-450 lines
- maximum: 500 lines (MUST NOT exceed)

**when to archive**: if docs/STATUS.md > 400 lines OR contains detailed sections from previous months

**what to archive**: content from months BEFORE the current month
- if today is January 2026, move December 2025 sections to .status_history/2025-12.md
- if today is February 2026, move January 2026 sections to .status_history/2026-01.md
- current month content stays in docs/STATUS.md

**how to archive** (this means MOVING content, not summarizing):
1. create .status_history/ directory if it doesn't exist
2. identify "### Month Year" sections from previous months in docs/STATUS.md
3. CUT the full section content (headers, bullet points, everything)
4. PASTE/APPEND to .status_history/YYYY-MM.md
   - if archive file exists: append to end of file
   - if archive file doesn't exist: create with header "# plyr.fm Status History - Month Year"
5. REPLACE the moved section in docs/STATUS.md with a brief cross-reference:
   ```
   ### December 2025

   See `.status_history/2025-12.md` for detailed history.
   ```
6. preserve document structure (keep "## recent work", "## priorities", "## technical state" headers)

CRITICAL: "archiving" = moving actual content to archive files, NOT condensing or summarizing in place.
the detailed write-ups must be preserved in .status_history/, not deleted.

VERIFY: run `wc -l docs/STATUS.md` after archiving. target 300-450 lines, must be under 500.

## task 3: write the audio overview

### deep investigation phase

before writing anything, you need to deeply understand what happened in the time window.
investigate it yourself, batching independent reads into one tool call:

1. **start from the change table in window_report.md**: it lists every change merged in the window and where each landed. read the ones that matter with `git show <commit>`; the message is the title, the diff is what happened

2. **for each significant change, understand the design decisions**:
   - what problem was being solved?
   - what approach was taken and why?
   - what are the key files changed?

3. **read the actual code changes** for the top 2-3 most significant ones:
   - `git show`, and the changed files as they are now
   - understand the architecture, not just the commit messages

4. **read background context**:
   - docs/STATUS.md (the current state)
   - docs/deployment/overview.md if it exists
   - Fetch https://atproto.com/guides/overview to understand ATProto primitives
   - Fetch https://atproto.com/guides/lexicon to understand NSIDs and lexicons

the investigation is for your understanding. the episode carries
only what a listener needs from it, in their words.

### write the podcast script

read `.tangled/ci/prompts/status-podcast.md` in full and follow it: it
says who the episode is for, what the two voices do, how to pick and
tell the stories, the words to avoid, the facts-and-tense rules, the
pronunciation, and the script format. write the script to
podcast_script.txt.

keep podcast_script.txt, window_report.md and ecosystem_context.md in place.

## task 4: name it

write one line to `pr_title.txt` saying what this status update covers, starting
with "chore: status maintenance - ". do not commit, push or open the pull request:
the script that started you does that with whatever you changed in docs/STATUS.md and
.status_history/, and puts the report, the context and the transcript in its body.
if you corrected something docs/STATUS.md had wrong, write that to `pr_note.txt`.
