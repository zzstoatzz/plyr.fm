-- Every track the Osprey rules worker (next/services/osprey) has counted toward
-- its account's uploads for the volume rule (rules/volume.sml), once per record.
--
-- The rule used to count an account's tracks by when next last indexed them
-- (track_records.indexed_at_us), which moves whenever a record is projected
-- again: a catalog reconcile or a reprojection moves every one of an account's
-- tracks to the same moment, so an artist with old tracks looked like a burst
-- of uploads, once per track. A track now counts once, when the worker first
-- sees it, and only if the record was made in the day before that (a record
-- next meets late, from a backfill or a newly indexed account, isn't a burst).
--
-- `counted` is false for a record the worker saw but didn't count, so it is
-- never weighed again. Like the rest of plyr_moderation, it cannot be rebuilt
-- from the network.
CREATE TABLE IF NOT EXISTS plyr_moderation.uploads (
    record_uri TEXT PRIMARY KEY CHECK (record_uri LIKE 'at://%'),
    owner_did TEXT NOT NULL CHECK (owner_did LIKE 'did:%'),
    seen_at_us BIGINT NOT NULL CHECK (seen_at_us >= 0),
    counted BOOLEAN NOT NULL
);

CREATE INDEX IF NOT EXISTS uploads_owner_seen_idx
    ON plyr_moderation.uploads (owner_did, seen_at_us) WHERE counted;

-- the volume rule's flags, by account and time, so it can tell a step it
-- already flagged in the day
CREATE INDEX IF NOT EXISTS ix_moderation_events_rule_volume
    ON plyr_moderation.events (subject_uri, created_at)
    WHERE actor = 'rule:volume';
