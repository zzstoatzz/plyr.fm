-- The audio a public track has had, one row for each. Replacing a track's audio
-- never deleted plyr.fm's copy; this is the list of them, so an artist can hear
-- an earlier one and put it back: internal/delivery/postgres_track_versions.zig.
--
-- It isn't in anyone's repository and can't be read again from one, so it is
-- outside plyr_index, and the nightly backup is its only other copy.
CREATE TABLE plyr_catalog.track_versions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    record_uri TEXT NOT NULL,
    owner_did TEXT NOT NULL,
    -- what it plays from: the record's audioUrl when plyr.fm holds it, else its blob's copy
    file_key TEXT NOT NULL,
    -- every file the record named for it. Copying an upload's original to the
    -- artist's server adds one, and is still the same audio
    file_keys TEXT[] NOT NULL,
    -- what the record said, to say it again; the first is null when plyr.fm doesn't hold it
    audio_url TEXT,
    blob_cid TEXT,
    media_type TEXT,
    file_type TEXT,
    duration_seconds BIGINT,
    -- null when it was there before this table was; `stored_at` says when then
    since TIMESTAMPTZ,
    -- null while the track plays it
    replaced_at TIMESTAMPTZ,
    -- the audio as the artist sent it, from the audio worker, and when it was
    -- asked. A size still missing after that means it has no such file
    size_bytes BIGINT CHECK (size_bytes >= 0),
    stored_at TIMESTAMPTZ,
    asked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_track_versions_playing ON plyr_catalog.track_versions (record_uri) WHERE replaced_at IS NULL;
CREATE INDEX ix_track_versions_record ON plyr_catalog.track_versions (record_uri);
CREATE INDEX ix_track_versions_owner ON plyr_catalog.track_versions (owner_did);
CREATE INDEX ix_track_versions_unasked ON plyr_catalog.track_versions (id) WHERE size_bytes IS NULL;

-- since when a newer public record names other audio. The files it left stop
-- being served to everyone a while after: internal/delivery/served_files.zig
ALTER TABLE plyr_catalog.track_files ADD COLUMN replaced_at TIMESTAMPTZ;
UPDATE plyr_catalog.track_files SET replaced_at = now() WHERE NOT current;

CREATE OR REPLACE FUNCTION plyr_index.stamp_track_files() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    keys TEXT[] := plyr_catalog.file_keys(NEW.audio_blob_cid, NEW.audio_url);
    held TEXT := (plyr_catalog.file_keys(NULL, NEW.audio_url))[1];
    playing BIGINT;
BEGIN
    UPDATE plyr_catalog.track_files SET current = FALSE, replaced_at = now()
    WHERE record_uri = NEW.record_uri AND current AND file_key <> ALL (keys);
    INSERT INTO plyr_catalog.track_files AS kept (record_uri, file_key, owner_did)
    SELECT NEW.record_uri, key, NEW.owner_did FROM unnest(keys) AS key
    ON CONFLICT (record_uri, file_key) DO UPDATE SET current = TRUE, replaced_at = NULL WHERE NOT kept.current;

    IF TG_OP = 'UPDATE' AND (OLD.deleted OR OLD.audio_space IS NOT NULL OR OLD.support_gate_type IS NOT NULL) THEN
        -- back from being private: the same audio, though its file can be another one
        DELETE FROM plyr_catalog.track_versions
        WHERE record_uri = NEW.record_uri AND replaced_at IS NULL AND NOT file_keys && keys;
    ELSE
        UPDATE plyr_catalog.track_versions SET replaced_at = now()
        WHERE record_uri = NEW.record_uri AND replaced_at IS NULL AND NOT file_keys && keys;
    END IF;
    IF keys = '{}' THEN RETURN NULL; END IF;
    -- the one it plays, or an earlier one put back
    SELECT id INTO playing FROM plyr_catalog.track_versions
    WHERE record_uri = NEW.record_uri AND file_keys && keys
    ORDER BY replaced_at DESC NULLS FIRST LIMIT 1;
    IF playing IS NULL THEN
        INSERT INTO plyr_catalog.track_versions (record_uri, owner_did, file_key, file_keys, audio_url, blob_cid,
            media_type, file_type, duration_seconds, since)
        VALUES (NEW.record_uri, NEW.owner_did, COALESCE(held, keys[1]), keys, CASE WHEN held IS NOT NULL THEN NEW.audio_url END,
            NEW.audio_blob_cid, NEW.audio_blob_media_type, NEW.file_type, NEW.duration_seconds, now());
    ELSE
        UPDATE plyr_catalog.track_versions SET replaced_at = NULL, file_key = COALESCE(held, keys[1]),
            file_keys = keys, audio_url = CASE WHEN held IS NOT NULL THEN NEW.audio_url END,
            blob_cid = NEW.audio_blob_cid, media_type = NEW.audio_blob_media_type,
            file_type = NEW.file_type, duration_seconds = NEW.duration_seconds
        WHERE id = playing;
    END IF;
    RETURN NULL;
END
$$;

INSERT INTO plyr_catalog.track_versions (record_uri, owner_did, file_key, file_keys, audio_url, blob_cid,
    media_type, file_type, duration_seconds)
SELECT record_uri, owner_did, COALESCE(held, keys[1]), keys, CASE WHEN held IS NOT NULL THEN audio_url END,
    audio_blob_cid, audio_blob_media_type, file_type, duration_seconds
FROM (
    SELECT t.*, plyr_catalog.file_keys(t.audio_blob_cid, t.audio_url) AS keys,
        (plyr_catalog.file_keys(NULL, t.audio_url))[1] AS held
    FROM plyr_index.track_records AS t
    WHERE NOT t.deleted AND t.audio_space IS NULL AND t.support_gate_type IS NULL
) AS playing WHERE keys <> '{}';

-- Audio replaced since 0090, which kept its files but not what the record said
-- about them. An upload beside its original is one audio with two files: the
-- upload stands for both, and an original on its own for itself.
INSERT INTO plyr_catalog.track_versions (record_uri, owner_did, file_key, file_keys, audio_url, blob_cid, replaced_at)
SELECT f.record_uri, f.owner_did, f.file_key, ARRAY[f.file_key],
    CASE WHEN f.file_key LIKE 'media/%' THEN 'https://media.plyr.fm/' || f.file_key
        WHEN f.file_key LIKE 'old/%' THEN 'https://audio.plyr.fm/audio/' || substr(f.file_key, 5) END,
    CASE WHEN f.file_key LIKE 'audio/%' THEN substr(f.file_key, 7) END, f.replaced_at
FROM plyr_catalog.track_files AS f
JOIN plyr_index.track_records AS t ON t.record_uri = f.record_uri
WHERE NOT f.current AND NOT t.deleted AND t.audio_space IS NULL AND t.support_gate_type IS NULL
    AND (f.file_key NOT LIKE 'audio/%' OR NOT EXISTS (
        SELECT 1 FROM plyr_catalog.track_files AS u
        WHERE u.record_uri = f.record_uri AND NOT u.current AND u.file_key NOT LIKE 'audio/%'));

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT ON plyr_catalog.track_versions TO plyr_zig_canary;
    END IF;
END
$grants$;
