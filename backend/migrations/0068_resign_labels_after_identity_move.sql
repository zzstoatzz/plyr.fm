-- The labels next carried over to moderation.plyr.fm (seq 100021-100040,
-- event_id NULL: written by postgres_labels.reissue at boot) were signed at
-- 21:58 UTC on 2026-11-29, half an hour before the account's identity named
-- next's label key and endpoint. Bluesky's appview never showed them. Drop
-- those carried-over rows so the next boot's reissue signs each one again
-- with a new seq and a new cts: consumers at cursor 100040 receive them as
-- new events, verified against the identity as it is now. Decisions (rows
-- with an event_id) are untouched, and nothing is announced.
DELETE FROM plyr_moderation.labels
WHERE src = 'did:plc:xnk7t5cvnnvzkmbf7wpss527'
  AND event_id IS NULL
  AND seq BETWEEN 100021 AND 100040;
