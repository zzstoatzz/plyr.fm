# moderation worker

One small Fly machine (`plyr-moderation-worker`) that makes a moderation pass
every ten minutes: [osprey](../osprey/README.md) scans what is new, the
[herald](../herald/README.md) posts and messages, and the
[written rules](../moderation/README.md) close the obvious cases in between.
`worker.py` only starts them, in the order in `STEPS`.

- **one copy:** it holds a lock in Postgres while it works, so a second copy, on
  Fly or anywhere else, waits. If its connection drops it stops the step under way
  and queues for the lock again.
- **catching up:** each job keeps its place in the database, so after a gap a pass
  starts where the last one ended, oldest first.
- **being stopped:** a scan ends at once and is picked up later. A post under way is
  sent and recorded first.
- **being watched:** each pass logs `moderation pass done` to Logfire, with the steps
  that failed. The Logfire alert `moderation passes stopped` posts to Discord after an
  hour without a clean one.

| secret | |
| --- | --- |
| `DATABASE_URL` | the direct host (a pooled one can't hold the lock), as `plyr_moderation_worker`. Only that login can touch where the scans and posts got to (`services/api/scripts/deploy_database`) |
| `AUDD_API_TOKEN`, `ANTHROPIC_API_KEY` | the scan; the second one also reads covers and what no rule fits |
| `HERALD_HANDLE`, `HERALD_APP_PASSWORD` | moderation.plyr.fm, with direct-message access |
| `LOGFIRE_WRITE_TOKEN` | the log of each pass |

```bash
# from the repo root
flyctl deploy --remote-only --ha=false -c services/moderation-worker/fly.toml --dockerfile services/moderation-worker/Dockerfile .
TEST_DATABASE_URL=... uv run --no-project --with 'psycopg[binary]' --with pytest python -m pytest -q services/moderation-worker
```
