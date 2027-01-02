-- Each account's notifications as one list, newest first. Working them out on
-- every read meant gathering every like and comment on every one of an
-- artist's tracks to show 50 or count the unread ones, so the cost grew with
-- everything that ever happened. Here a read walks the newest rows and stops.
--
-- A row holds only who it's for, when, and which records to look at. Titles,
-- names and a comment's words stay in their own tables. So does anything that
-- can change under a notification (a track taken down, an account gone,
-- comments turned off), which the read checks for the rows it shows.
--
-- Triggers keep it in step for every writer (stream projector, snapshot
-- reconciler, repair), in the same transaction as the record. It holds nothing
-- the records don't, so it can be dropped and filled again.

CREATE TABLE plyr_index.notifications (
    sort_at_us BIGINT NOT NULL,
    recipient_did TEXT NOT NULL CHECK (recipient_did LIKE 'did:%'),
    author_did TEXT NOT NULL CHECK (author_did <> recipient_did),
    reason TEXT NOT NULL CHECK (reason IN ('like', 'comment', 'feature')),
    -- the record that caused it, and the track it's about
    uri TEXT NOT NULL,
    subject_uri TEXT NOT NULL,
    PRIMARY KEY (uri, recipient_did)
);

CREATE INDEX ix_notifications_recipient
    ON plyr_index.notifications (recipient_did, sort_at_us DESC, uri DESC);

-- likes and comments: for whoever's repository the subject is in
CREATE FUNCTION plyr_index.notify_subject_owners() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        DELETE FROM notifications WHERE reason = TG_ARGV[0];
        RETURN NULL;
    END IF;
    IF TG_OP <> 'INSERT' THEN
        DELETE FROM notifications AS n USING old_rows AS r WHERE n.uri = r.record_uri;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        INSERT INTO notifications (sort_at_us, recipient_did, author_did, reason, uri, subject_uri)
        SELECT LEAST(r.record_created_at_us, r.indexed_at_us), split_part(r.subject_uri, '/', 3),
            r.owner_did, TG_ARGV[0], r.record_uri, r.subject_uri
        FROM new_rows AS r
        WHERE NOT r.deleted AND r.record_created_at_us IS NOT NULL
          AND split_part(r.subject_uri, '/', 3) LIKE 'did:%'
          AND split_part(r.subject_uri, '/', 3) <> r.owner_did
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN NULL;
END
$$;

-- features: for everyone the track names
CREATE FUNCTION plyr_index.notify_featured() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        DELETE FROM notifications WHERE reason = 'feature';
        RETURN NULL;
    END IF;
    IF TG_OP <> 'INSERT' THEN
        DELETE FROM notifications AS n USING old_rows AS r
        WHERE n.uri = r.record_uri AND cardinality(r.featured_dids) > 0;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        INSERT INTO notifications (sort_at_us, recipient_did, author_did, reason, uri, subject_uri)
        SELECT LEAST(r.record_created_at_us, r.indexed_at_us), featured.did,
            r.owner_did, 'feature', r.record_uri, r.record_uri
        FROM new_rows AS r CROSS JOIN LATERAL unnest(r.featured_dids) AS featured (did)
        WHERE NOT r.deleted AND r.record_created_at_us IS NOT NULL
          AND featured.did LIKE 'did:%' AND featured.did <> r.owner_did
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN NULL;
END
$$;

CREATE TRIGGER like_records_inserted_notify AFTER INSERT ON plyr_index.like_records
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_subject_owners('like');
CREATE TRIGGER like_records_updated_notify AFTER UPDATE ON plyr_index.like_records
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_subject_owners('like');
CREATE TRIGGER like_records_deleted_notify AFTER DELETE ON plyr_index.like_records
    REFERENCING OLD TABLE AS old_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_subject_owners('like');
CREATE TRIGGER like_records_emptied_notify AFTER TRUNCATE ON plyr_index.like_records
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_subject_owners('like');

CREATE TRIGGER comment_records_inserted_notify AFTER INSERT ON plyr_index.comment_records
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_subject_owners('comment');
CREATE TRIGGER comment_records_updated_notify AFTER UPDATE ON plyr_index.comment_records
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_subject_owners('comment');
CREATE TRIGGER comment_records_deleted_notify AFTER DELETE ON plyr_index.comment_records
    REFERENCING OLD TABLE AS old_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_subject_owners('comment');
CREATE TRIGGER comment_records_emptied_notify AFTER TRUNCATE ON plyr_index.comment_records
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_subject_owners('comment');

CREATE TRIGGER track_records_inserted_notify AFTER INSERT ON plyr_index.track_records
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_featured();
CREATE TRIGGER track_records_updated_notify AFTER UPDATE ON plyr_index.track_records
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_featured();
CREATE TRIGGER track_records_deleted_notify AFTER DELETE ON plyr_index.track_records
    REFERENCING OLD TABLE AS old_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_featured();
CREATE TRIGGER track_records_emptied_notify AFTER TRUNCATE ON plyr_index.track_records
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.notify_featured();

-- creating the triggers holds off writers until this commits, so nothing is
-- missed between the two
INSERT INTO plyr_index.notifications (sort_at_us, recipient_did, author_did, reason, uri, subject_uri)
SELECT LEAST(r.record_created_at_us, r.indexed_at_us), split_part(r.subject_uri, '/', 3),
    r.owner_did, r.reason, r.record_uri, r.subject_uri
FROM (
    SELECT 'like' AS reason, record_uri, owner_did, subject_uri, record_created_at_us, indexed_at_us
    FROM plyr_index.like_records WHERE NOT deleted
    UNION ALL
    SELECT 'comment', record_uri, owner_did, subject_uri, record_created_at_us, indexed_at_us
    FROM plyr_index.comment_records WHERE NOT deleted
) AS r
WHERE r.record_created_at_us IS NOT NULL
  AND split_part(r.subject_uri, '/', 3) LIKE 'did:%'
  AND split_part(r.subject_uri, '/', 3) <> r.owner_did;

INSERT INTO plyr_index.notifications (sort_at_us, recipient_did, author_did, reason, uri, subject_uri)
SELECT LEAST(r.record_created_at_us, r.indexed_at_us), featured.did,
    r.owner_did, 'feature', r.record_uri, r.record_uri
FROM plyr_index.track_records AS r CROSS JOIN LATERAL unnest(r.featured_dids) AS featured (did)
WHERE NOT r.deleted AND r.record_created_at_us IS NOT NULL
  AND featured.did LIKE 'did:%' AND featured.did <> r.owner_did
ON CONFLICT DO NOTHING;

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT ON plyr_index.notifications TO plyr_zig_canary;
    END IF;
END
$grants$;
