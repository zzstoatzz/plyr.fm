# herald (posts from @moderation.plyr.fm)

> The [Zig worker](../moderation-worker/README.md) runs scheduled posts and DMs. This Python package supplies comparison fixtures and manual profile commands.

Posts from plyr.fm's labeler account. It has four jobs, run every 10 minutes
by the [moderation worker](../moderation-worker/README.md):

- **decisions**: every public moderation action in the log
  (`plyr_moderation.events`) becomes a post within about ten minutes: labels,
  withdrawn labels and removals from discovery. Reports, scan flags and
  reviews that ended with no action are never posted (the reasons are in
  `src/plyr_herald/decisions.py`). A later action on
  the same track or account replies under the newest post about it, so each
  subject's history reads as one thread. No @-mentions, no link cards.
- **digest**: once a day, on the first run after 6pm in Chicago, the day's new
  uploads, when there are any: a post with a cover card, then replies that
  list each track with its link, and new albums and playlists last. A track is
  listed when the latest feed shows it and anyone can play it (no closed or
  supporter-only tracks, nothing from an account labeled ai). Each track is
  listed once.
- **queue**: reports and scan or rule flags that came in since the last run go
  to each moderator (`HERALD_MODERATOR_DIDS`, default nate; keep it in step
  with `MODERATION_OPERATOR_DIDS` in `services/api/fly.canary.toml`) as one
  bluesky direct message, with what came in and a link to the queue. These
  are never posted in public. The app password needs direct-message access.

- **uploads**: the tracks uploaded since the last run go to each moderator as
  one direct message, each linked to its page. A track is told once, when the
  rules worker first counts it (`plyr_moderation.uploads`); unlisted and private
  tracks and the live checks' own are left out.

**profile** brings the account's name, bio, avatar, banner, pinned post and label
wording in line with `src/plyr_herald/profile.py`, changing only what differs. The
moderation worker's machine is the only place with the account's password, so after
a change there, deploy the worker and run it on that machine:

```sh
flyctl ssh console --app plyr-moderation-worker -C "sh -c 'cd /app/services/herald && .venv/bin/python -m plyr_herald profile'"
```

## state

Migration `0066_add_herald_posts.sql`: the cursor through the log, every post
made (so later actions can reply in thread) and which records a digest has
listed. A first run starts at the newest log entry rather than announcing the
past.

## running it

```sh
uv run --group dev pytest -q                       # TEST_DATABASE_URL for the postgres cases
DATABASE_URL=... uv run python -m plyr_herald decisions --dry-run
DATABASE_URL=... uv run python -m plyr_herald digest --dry-run   # prints today's digest, whatever the hour
uv run python -m plyr_herald profile --dry-run      # writes avatar.png and banner.png here
```

A dry run prints instead of posting and rolls back every write. Posting needs
`HERALD_HANDLE` and `HERALD_APP_PASSWORD` (an app password for
moderation.plyr.fm; it refuses to post as any other DID). Optional:
`HERALD_SITE_URL` (default `https://plyr.fm`), `HERALD_APPVIEW_URL`
(default `https://api.plyr.fm`), `HERALD_TIMEZONE`, `HERALD_DIGEST_HOUR`.
