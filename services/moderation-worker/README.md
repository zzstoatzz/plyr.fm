# moderation worker

One Zig process runs the scheduled moderation jobs. The existing Fly app uses
`moderation loop` and has no public listener. Shipping the image is manual.
The Python services remain available for comparisons and separate tools
(the moderation MCP server and manual labeler profile maintenance). None is
started by this worker.

## run locally

Use Zig 0.17.1, libpq, libcurl, GLib, Cairo, fonts, ffmpeg and ffprobe.
The [Dockerfile](Dockerfile) uses the repository root as its build context.
The test also needs uv and PostgreSQL server tools. Run it as an ordinary
user. Set `PG_BIN_DIR` if `pg_config --bindir` points elsewhere.

```sh
cd services/moderation-worker
./build -O ReleaseSafe
./test
```

The test starts disposable Postgres, loads the API migrations except the
unrelated pgvector index, and runs a fixture build with loopback HTTP and
fake credentials. It compares the resulting events, verdicts, messages and
threads with the Python implementations. The production executable has no
fixture switch. For a real local PDS and group host, build the fixture and
run [the group test](../api/scripts/test_moderation_group.py) with
`TEST_GROUP_NOTIFICATIONS=1` and the binaries listed there.

`zig-out/bin/main once` runs a pass. Pass a single job name instead to run
only that job. **Both write and send by default.** Append `--dry-run`
for a preview. This skips paid scans and Claude triage, prints messages
locally, and rolls back database transactions. It can still read external
services, sign in to read the group and consume database sequence numbers.
Use a disposable database for testing. Treat preview output as private.

## configuration

| Setting | Purpose |
| --- | --- |
| `DATABASE_URL` | Direct Postgres connection as `plyr_moderation_worker`. A transaction pool cannot hold the session lock. |
| `AUDD_API_TOKEN` | Without it, audio scans, holds and the digest wait. Cover scans continue. |
| `ANTHROPIC_API_KEY` | Cover policy and limited review triage. |
| `HERALD_HANDLE`, `HERALD_APP_PASSWORD` | Bot credentials with chat access. The worker checks the returned DID before use. |
| `HERALD_DID`, `HERALD_PDS` | Expected bot identity and HTTPS PDS. Defaults are the plyr.fm moderation DID and bsky.social. |
| `HERALD_MODERATOR_DIDS` | Comma-separated operators for private queue, daily and upload alerts. Other bot DIDs default to an empty list. Set this explicitly when self-hosting. |
| `HERALD_SITE_URL`, `HERALD_APPVIEW_URL` | Site and API origins. Defaults are https://plyr.fm and https://api.plyr.fm. |
| `HERALD_TIMEZONE`, `HERALD_RULES_HOUR`, `HERALD_DIGEST_HOUR` | Local daily schedule, default America/Chicago at 09 and 18. |
| `LOGFIRE_WRITE_TOKEN` | Optional OTLP heartbeat for the existing moderation pass alert. |

### group notifications

Configure the [dedicated approval group](../api/docs/moderation.md) first.
Add the bot as an ordinary member who can read members and list requests.
Give the worker the API's `MODERATION_GROUP_HOST`, `MODERATION_GROUP_HOST_DID`
and `MODERATION_GROUP_DID`. Set `MODERATION_GROUP_URL` to the same HTTPS
group page as the site's `PUBLIC_MODERATION_GROUP_URL`. Leave the group
settings unset to disable this job.

Every pass reads all pages with fresh method-specific service tokens.
Current members except the bot receive a private DM with the applicant's
handle or DID, a shortened note and the group link. Approval happens there.
A new member gets a welcome DM linking the queue and group. The first pass
seeds existing members silently and announces pending requests. A request
resolved between polls won't generate an obsolete request DM. A membership
change entirely between polls can be missed. Chat delivery depends on the
recipient's settings. A followers-only refusal skips that event for that
recipient. Other failures retry on the next pass. Group membership alone never subscribes someone to
the operator alerts.

The host owns membership. Back it up separately. The worker keeps only
hashed delivery keys under `grp:` in `plyr_moderation.herald_cursor`.
It records each success, retries outstanding deliveries and prunes obsolete
keys only after complete reads. Host failure never falls back to a static
recipient list. Delivery is at least once while pending. A crash between
sending and recording can cause a duplicate.

## jobs and recovery

1. `scan` revisits holds, checks audio and covers, and counts new uploads.
   The active scan rules are in [scan.zig](src/scan.zig) and
   [evidence.zig](src/evidence.zig). No SML or Osprey runtime is needed.
2. `decisions` posts only public actions and eligible follow-ups.
   `digest` resumes unfinished threads before listing public releases.
3. `rules` applies [the ordered policy](src/rules.json). The parity test
   checks this against the previous rules.toml. Rebuild after editing.
   Reopened reviews stay with people. Claude can only acknowledge an
   eligible automatic flag. It cannot issue labels or close a human report.
4. `groups`, `queue`, `rules-daily` and `uploads` send private messages.

The same advisory lock serializes passes and `hold -- <command>`.
A pass starts every ten minutes. Each step has a time budget and bounded
network calls. Shutdown lets an in-flight send finish and be recorded.
A lost database session stops further writes. An individual job failure
leaves the other jobs runnable and appears in the Logfire heartbeat.

Back up the moderation and quota schemas. A network replay cannot rebuild
the event log, scan history, decisions or delivery state. Restore those
tables together before restarting. Never run both implementations on
different databases against the same bot. The first run without cursors
starts at the current head. Existing scan cursors and digest reply segments
are read in place. No migration or cursor reset is required.

## integration smoke check

Run `moderation smoke` on a one-off machine using the candidate image
and the worker's environment. It renders a card, generates a short test tone,
reads Postgres in read-only mode, reads the public feed, verifies the bot DID
and chat access, and exercises AuDD, both Claude schemas, MusicBrainz and
ListenBrainz. This uses real provider quota. It never starts the scheduler,
moves cursors, posts or sends DMs. Look for `smoke complete` and exit code 0.
