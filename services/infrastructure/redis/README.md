# jams redis

`plyr-redis-jams-next` holds jams and personal queues for the coordinator
(`services/api/fly.jams.toml`). `fly.jams-next.toml` is its config: Redis 7 with
an append-only file synced on every write, on a 1 GB volume, and no eviction.
It has no public address.

`.tangled/workflows/jams-redis.yml` deploys it; never deploy it from a laptop. The password
is the `REDIS_PASSWORD` Fly secret and has to match the one in the
coordinator's connection string, so change both together.
