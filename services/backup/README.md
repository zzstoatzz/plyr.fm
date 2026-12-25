# backup

Every night at 08:53 UTC `.tangled/workflows/backup.yml` starts a Fly machine
(`plyr-db-backup`) that copies the whole database to the
private R2 bucket `plyr-db-backups`, then proves the copy works: it downloads
the file, restores it into an empty Postgres and compares every row with what it
dumped. Everything it does is in [`backup`](backup).

- `daily/` is kept 35 days and `monthly/` 400 days. Nobody can delete or replace
  a daily file for its first 30 days, or a monthly one for its first year.
- files are encrypted with [age](https://age-encryption.org) to the keys in
  `recipients.txt`: nate's laptop and heavypad.
- it reads the database as `plyr_backup`, which can't write.
- a good run logs `postgres backup verified` to Logfire. The alert
  "no good postgres backup" posts to Discord when 28 hours pass without one.

## get data back

**Something went wrong in the last 7 days:** use Neon first. It can restore the
`next-zig` branch to any moment in that window, into a new branch to look at.

**Neon can't help:** restore a file. This needs `age`, `rclone` and Postgres 17
tools with pgvector on the laptop, and an empty database in `$TARGET`.

```bash
rclone lsl r2:plyr-db-backups                    # pick a file
rclone copy r2:plyr-db-backups/daily/<file> .
age -d -i ~/.config/sops/age/keys.txt <file> |
  pg_restore --dbname="$TARGET" --no-owner --no-acl --exit-on-error
```

To run plyr.fm on it, the target also needs what a dump leaves out: the marker
comment `scripts/migrate` checks for, and the login roles with their grants
(`grep -i grant services/api/migrations/*.sql`).

## run one now

```bash
tangled pipeline trigger -R plyr.fm/plyr.fm -r "$(git rev-parse origin/main)" --ref refs/heads/main -w backup.yml
```
