-- The same for covers as 0090 does for audio: which tracks, albums and
-- playlists named which stored cover while they were public. A track sold or
-- shared with some people has a public record that still shows its cover, so
-- here every record that isn't deleted counts.
--
-- Not in track_files: a track whose audio isn't served has to wait, one whose
-- cover isn't can play.
CREATE TABLE plyr_catalog.cover_files (
    record_uri TEXT NOT NULL,
    -- 'images/{cid}', as the audio worker stores it
    file_key TEXT NOT NULL,
    owner_did TEXT NOT NULL,
    current BOOLEAN NOT NULL DEFAULT TRUE,
    left_behind BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (record_uri, file_key)
);
CREATE INDEX ix_cover_files_file ON plyr_catalog.cover_files (file_key);

-- The stored cover behind an address: the image worker's own, or the PDS
-- address it copies from (delivery/public_media.zig, canonicalImage).
CREATE FUNCTION plyr_catalog.cover_key(url TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT 'images/' || COALESCE(
        (regexp_match(url, '^https://(?:media[.]plyr[.]fm|plyr-next-audio[.][a-z0-9-]+[.]workers[.]dev)/images/(bafkrei[a-z2-7]{52})(?:[?#]|$)'))[1],
        (regexp_match(url, '^https://[^/?#@]+/xrpc/com[.]atproto[.]sync[.]getBlob[?](?:[^#]*&)?cid=(bafkrei[a-z2-7]{52})(?:[&#]|$)'))[1])
$$;

CREATE FUNCTION plyr_index.stamp_cover_files() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    -- the one table has image_url, the other cover_blob_cid
    named TEXT := COALESCE(plyr_catalog.cover_key(to_jsonb(NEW) ->> 'image_url'), 'images/' || (to_jsonb(NEW) ->> 'cover_blob_cid'));
BEGIN
    UPDATE plyr_catalog.cover_files SET current = FALSE
    WHERE record_uri = NEW.record_uri AND current AND file_key IS DISTINCT FROM named;
    IF named IS NOT NULL THEN
        INSERT INTO plyr_catalog.cover_files AS kept (record_uri, file_key, owner_did)
        VALUES (NEW.record_uri, named, NEW.owner_did)
        ON CONFLICT (record_uri, file_key) DO UPDATE SET current = TRUE WHERE NOT kept.current;
    END IF;
    RETURN NULL;
END
$$;

CREATE TRIGGER cover_files_stamp AFTER INSERT OR UPDATE ON plyr_index.track_records
FOR EACH ROW WHEN (NOT NEW.deleted) EXECUTE FUNCTION plyr_index.stamp_cover_files();
CREATE TRIGGER cover_files_stamp AFTER INSERT OR UPDATE ON plyr_index.list_records
FOR EACH ROW WHEN (NOT NEW.deleted) EXECUTE FUNCTION plyr_index.stamp_cover_files();

INSERT INTO plyr_catalog.cover_files (record_uri, file_key, owner_did, left_behind)
SELECT r.record_uri, r.file_key, r.owner_did, NOT COALESCE(a.available, FALSE)
FROM (
    SELECT record_uri, plyr_catalog.cover_key(image_url) AS file_key, owner_did
    FROM plyr_index.track_records WHERE NOT deleted
    UNION ALL
    SELECT record_uri, 'images/' || cover_blob_cid, owner_did
    FROM plyr_index.list_records WHERE NOT deleted
) AS r
LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = r.owner_did
WHERE r.file_key IS NOT NULL;

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT ON plyr_catalog.cover_files TO plyr_zig_canary;
    END IF;
END
$grants$;
