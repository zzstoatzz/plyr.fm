-- plyr.fm stores files that public tracks play from. This remembers which
-- tracks named which file while they were public, so that once no public track
-- uses a file, plyr.fm can stop serving it, and serve it again when one does.
-- The bytes stay where they are either way: internal/delivery/served_files.zig.
--
-- A record stops naming its files when it is deleted, and one can be dropped
-- from plyr_index and read again, so this is kept outside it.
CREATE TABLE plyr_catalog.track_files (
    record_uri TEXT NOT NULL,
    -- 'audio/{cid}' or 'media/{owner}/{upload}', as the audio worker stores it
    file_key TEXT NOT NULL,
    owner_did TEXT NOT NULL,
    -- the public record named it last time it was read, not an audio since replaced
    current BOOLEAN NOT NULL DEFAULT TRUE,
    -- its account was already gone when this table was made, and hasn't been back
    left_behind BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (record_uri, file_key)
);
CREATE INDEX ix_track_files_file ON plyr_catalog.track_files (file_key);

-- Files plyr.fm holds but doesn't serve. A row is written before the audio
-- worker is told to stop, and goes only once it has been told to start again,
-- so a file without a row here is always served.
CREATE TABLE plyr_catalog.closed_files (
    file_key TEXT PRIMARY KEY,
    -- the worker confirmed it
    applied BOOLEAN NOT NULL DEFAULT FALSE,
    -- when the worker was last asked in vain; 0 when it wasn't
    failed_at_us BIGINT NOT NULL DEFAULT 0 CHECK (failed_at_us >= 0),
    closed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- numbers each decision sent to the worker, which refuses an older one
CREATE SEQUENCE plyr_catalog.file_turns;

-- The files behind a record's audio: its blob's copy, and its audioUrl when
-- plyr.fm serves it.
CREATE FUNCTION plyr_catalog.file_keys(blob_cid TEXT, audio_url TEXT) RETURNS TEXT[]
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT COALESCE(array_agg(DISTINCT key), '{}') FROM (
        SELECT 'audio/' || blob_cid AS key WHERE blob_cid ~ '^b[a-z2-7]{58}$'
        UNION ALL
        SELECT (regexp_match(served.url,
            '^https://(?:media[.]plyr[.]fm|plyr-next-audio[.][a-z0-9-]+[.]workers[.]dev)/(audio/b[a-z2-7]{58}|media/[a-f0-9]{64}/[0-9a-f-]{36})(?:[/?#]|$)'))[1]
        FROM (
            SELECT audio_url AS url
            UNION ALL
            SELECT origin_url FROM plyr_catalog.legacy_audio_copies WHERE legacy_url = audio_url
        ) AS served
    ) AS named WHERE key IS NOT NULL
$$;

CREATE FUNCTION plyr_index.stamp_track_files() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    keys TEXT[] := plyr_catalog.file_keys(NEW.audio_blob_cid, NEW.audio_url);
BEGIN
    UPDATE plyr_catalog.track_files SET current = FALSE
    WHERE record_uri = NEW.record_uri AND current AND file_key <> ALL (keys);
    INSERT INTO plyr_catalog.track_files AS kept (record_uri, file_key, owner_did)
    SELECT NEW.record_uri, key, NEW.owner_did FROM unnest(keys) AS key
    ON CONFLICT (record_uri, file_key) DO UPDATE SET current = TRUE WHERE NOT kept.current;
    RETURN NULL;
END
$$;

CREATE TRIGGER track_files_stamp
AFTER INSERT OR UPDATE ON plyr_index.track_records
FOR EACH ROW
WHEN (NOT NEW.deleted AND NEW.audio_space IS NULL AND NEW.support_gate_type IS NULL)
EXECUTE FUNCTION plyr_index.stamp_track_files();

INSERT INTO plyr_catalog.track_files (record_uri, file_key, owner_did, left_behind)
SELECT t.record_uri, key, t.owner_did, NOT COALESCE(a.available, FALSE)
FROM plyr_index.track_records AS t
LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = t.owner_did
CROSS JOIN LATERAL unnest(plyr_catalog.file_keys(t.audio_blob_cid, t.audio_url)) AS key
WHERE NOT t.deleted AND t.audio_space IS NULL AND t.support_gate_type IS NULL;

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT USAGE ON SCHEMA plyr_catalog TO plyr_zig_canary;
        GRANT SELECT ON plyr_catalog.track_files, plyr_catalog.closed_files TO plyr_zig_canary;
    END IF;
END
$grants$;
