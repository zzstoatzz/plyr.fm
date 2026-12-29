-- The files the audio worker was told to serve. Until now it served every file
-- it wasn't told to stop; a file nobody remembered stayed open. With this list
-- it can refuse whatever isn't on it: internal/delivery/served_files.zig.
--
-- Outside plyr_index, so that rebuilding the index closes nothing.
CREATE TABLE plyr_catalog.open_files (
    file_key TEXT PRIMARY KEY,
    -- the worker confirmed it
    applied BOOLEAN NOT NULL DEFAULT FALSE,
    -- when the worker was last asked in vain; 0 when it wasn't
    failed_at_us BIGINT NOT NULL DEFAULT 0 CHECK (failed_at_us >= 0)
);

-- 0092's, and the first plyr.fm's pictures: 'old-images/{name}' for every
-- address of one, at the bucket's root or in its folder, or its small copy. The
-- r2.dev hosts are that bucket's earlier addresses.
CREATE OR REPLACE FUNCTION plyr_catalog.cover_key(url TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT COALESCE(
        'images/' || (regexp_match(url, '^https://(?:media[.]plyr[.]fm|plyr-next-audio[.][a-z0-9-]+[.]workers[.]dev)/images/(bafkrei[a-z2-7]{52})(?:[?#]|$)'))[1],
        'images/' || (regexp_match(url, '^https://[^/?#@]+/xrpc/com[.]atproto[.]sync[.]getBlob[?](?:[^#]*&)?cid=(bafkrei[a-z2-7]{52})(?:[&#]|$)'))[1],
        'old-images/' || regexp_replace((regexp_match(url,
            '^https://(?:images[.]plyr[.]fm|pub-(?:7ea7ea9a6f224f4f8c0321a2bb008c5a|308b393655d9474fa790a0ff4200a3ca|148bea22ba8645d5b056ad9980e6f752)[.]r2[.]dev)/(?:images/)?([0-9a-zA-Z_-]{1,64})[.][0-9a-zA-Z]{2,5}(?:[?#]|$)'))[1], '_thumb$', ''))
$$;

-- The stored pictures a public record shows: a track's cover, a list's, an old
-- album's (from the first plyr.fm, not in its record), or an artist's picture.
CREATE FUNCTION plyr_catalog.picture_keys(record JSONB) RETURNS TEXT[]
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT COALESCE(array_agg(DISTINCT key), '{}') FROM (
        SELECT plyr_catalog.cover_key(record ->> 'image_url') AS key
        UNION ALL SELECT plyr_catalog.cover_key(record ->> 'avatar')
        UNION ALL SELECT 'images/' || (record ->> 'cover_blob_cid')
        UNION ALL SELECT plyr_catalog.cover_key(cover_url) FROM plyr_catalog.legacy_album_covers
            WHERE record_uri = record ->> 'record_uri'
    ) AS named WHERE key IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION plyr_index.stamp_cover_files() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    keys TEXT[] := plyr_catalog.picture_keys(to_jsonb(NEW));
BEGIN
    UPDATE plyr_catalog.cover_files SET current = FALSE
    WHERE record_uri = NEW.record_uri AND current AND file_key <> ALL (keys);
    INSERT INTO plyr_catalog.cover_files AS kept (record_uri, file_key, owner_did)
    SELECT NEW.record_uri, key, NEW.owner_did FROM unnest(keys) AS key
    ON CONFLICT (record_uri, file_key) DO UPDATE SET current = TRUE WHERE NOT kept.current;
    RETURN NULL;
END
$$;

CREATE TRIGGER cover_files_stamp AFTER INSERT OR UPDATE ON plyr_index.profile_records
FOR EACH ROW WHEN (NOT NEW.deleted) EXECUTE FUNCTION plyr_index.stamp_cover_files();

INSERT INTO plyr_catalog.cover_files (record_uri, file_key, owner_did, left_behind)
SELECT r.record_uri, key, r.owner_did, NOT COALESCE(a.available, FALSE)
FROM (
    SELECT record_uri, owner_did, jsonb_build_object('record_uri', record_uri, 'image_url', image_url) AS record
    FROM plyr_index.track_records WHERE NOT deleted
    UNION ALL
    SELECT record_uri, owner_did, jsonb_build_object('record_uri', record_uri, 'cover_blob_cid', cover_blob_cid)
    FROM plyr_index.list_records WHERE NOT deleted
    UNION ALL
    SELECT record_uri, owner_did, jsonb_build_object('record_uri', record_uri, 'avatar', avatar)
    FROM plyr_index.profile_records WHERE NOT deleted
) AS r
LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = r.owner_did
CROSS JOIN LATERAL unnest(plyr_catalog.picture_keys(r.record)) AS key
ON CONFLICT DO NOTHING;

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT ON plyr_catalog.open_files TO plyr_zig_canary;
    END IF;
END
$grants$;
