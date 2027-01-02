-- A record in another app that links to a track here: a post, a blog, a card.
-- One row for each track it links to. The ingester finds them in the whole
-- network's stream as they happen (internal/ingest/share_feed.zig) and keeps
-- what its author's own server proved.
CREATE TABLE plyr_index.share_records (
    record_uri TEXT NOT NULL,
    subject_uri TEXT NOT NULL CHECK (split_part(subject_uri, '/', 3) LIKE 'did:%'),
    -- sharing your own track isn't news to you
    owner_did TEXT NOT NULL CHECK (owner_did LIKE 'did:%' AND owner_did <> split_part(subject_uri, '/', 3)),
    record_cid TEXT NOT NULL,
    -- the start of the app's record names, like app.bsky
    app TEXT NOT NULL CHECK (length(app) BETWEEN 1 AND 317),
    text TEXT CHECK (octet_length(text) BETWEEN 1 AND 4096),
    url TEXT CHECK (url LIKE 'https://%' AND octet_length(url) <= 2048),
    record_created_at TEXT NOT NULL,
    -- when it was made, or found if it claims a later time
    sort_at_us BIGINT NOT NULL CHECK (sort_at_us >= 0),
    -- false while the account is deactivated or suspended
    available BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (record_uri, subject_uri)
);

CREATE INDEX ix_share_records_owner ON plyr_index.share_records (owner_did);

ALTER TABLE plyr_index.notifications DROP CONSTRAINT notifications_reason_check;
ALTER TABLE plyr_index.notifications ADD CONSTRAINT notifications_reason_check
    CHECK (reason IN ('like', 'comment', 'feature', 'share'));

-- One post can link to several artists' tracks, and an edit can touch only some
-- of those rows, so a touched record's notifications are written again whole.
CREATE FUNCTION plyr_index.notify_shared() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        DELETE FROM notifications WHERE reason = 'share';
        RETURN NULL;
    END IF;
    DELETE FROM notifications AS n USING touched WHERE n.uri = touched.record_uri;
    INSERT INTO notifications (sort_at_us, recipient_did, author_did, reason, uri, subject_uri)
    SELECT s.sort_at_us, split_part(s.subject_uri, '/', 3), s.owner_did, 'share', s.record_uri, s.subject_uri
    FROM share_records AS s
    WHERE s.record_uri IN (SELECT record_uri FROM touched) AND s.available
    ORDER BY s.subject_uri
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$$;

CREATE TRIGGER share_records_inserted_notify AFTER INSERT ON plyr_index.share_records
    REFERENCING NEW TABLE AS touched
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_shared();
CREATE TRIGGER share_records_updated_notify AFTER UPDATE ON plyr_index.share_records
    REFERENCING NEW TABLE AS touched
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_shared();
CREATE TRIGGER share_records_deleted_notify AFTER DELETE ON plyr_index.share_records
    REFERENCING OLD TABLE AS touched
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_shared();
CREATE TRIGGER share_records_emptied_notify AFTER TRUNCATE ON plyr_index.share_records
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_shared();

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT ON plyr_index.share_records TO plyr_zig_canary;
    END IF;
END
$grants$;
