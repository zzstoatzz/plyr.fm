-- An artist's replaced audio has 10 GB of room across their tracks. Past that
-- the oldest versions go: postgres_track_versions.zig picks them, and
-- served_files.zig deletes their files a day later.
ALTER TABLE plyr_catalog.track_versions
    -- when it went past the room. One put back and replaced since is a version
    -- again, so this counts only while it is later than replaced_at
    ADD COLUMN dropped_at TIMESTAMPTZ;

-- Two uploads one track played before 0090 started keeping track of them. Their
-- names open nothing: only an address signed for the artist plays them.
WITH earlier (upload, since, replaced_at) AS (VALUES
    ('fe39e65c-c02b-4dcd-80cb-ca6c71647515', TIMESTAMPTZ '2026-12-29 04:22:50+00', TIMESTAMPTZ '2026-12-29 05:05:47+00'),
    ('324603e5-8eea-42e6-a43e-0238488a33fc', TIMESTAMPTZ '2026-12-29 05:05:47+00', TIMESTAMPTZ '2026-12-29 06:25:48+00')
), found AS (
    SELECT t.record_uri, t.owner_did, t.duration_seconds, e.since, e.replaced_at,
        'media/' || encode(sha256(convert_to(t.owner_did, 'UTF8')), 'hex') || '/' || e.upload AS file_key
    FROM earlier AS e
    JOIN plyr_index.track_records AS t ON t.record_uri = 'at://did:plc:xbtmt2zjwlrfegqvch7fboei/fm.plyr.track/3n5rskys5jsjb' AND NOT t.deleted
), named AS (
    INSERT INTO plyr_catalog.track_files (record_uri, file_key, owner_did, current, replaced_at)
    SELECT record_uri, file_key, owner_did, FALSE, replaced_at FROM found
    ON CONFLICT (record_uri, file_key) DO NOTHING
    RETURNING file_key
)
INSERT INTO plyr_catalog.track_versions (record_uri, owner_did, file_key, file_keys, audio_url, media_type, file_type, duration_seconds, since, replaced_at)
SELECT record_uri, owner_did, file_key, ARRAY[file_key], 'https://media.plyr.fm/' || file_key, 'audio/flac', 'flac', duration_seconds, since, replaced_at
FROM found JOIN named USING (file_key);
