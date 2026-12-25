-- The rules worker scans audio hosted elsewhere when it first meets a track, by
-- its own memory (plyr_moderation.uploads, 0076). Tracks it walked before that
-- table existed aren't in it, so write them down as met and not counted: they
-- would otherwise look new the next time they are indexed. Tracks past the
-- worker's cursor are left for it to meet.
INSERT INTO plyr_moderation.uploads (record_uri, owner_did, seen_at_us, counted)
SELECT t.record_uri, t.owner_did, t.indexed_at_us, FALSE
FROM plyr_index.track_records t
JOIN plyr_moderation.rule_cursors c ON c.name = 'tracks'
WHERE NOT t.deleted AND (t.indexed_at_us, t.record_uri) <= (c.indexed_at_us, c.record_uri)
ON CONFLICT (record_uri) DO NOTHING;
