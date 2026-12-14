-- When each track first showed up in each list, so stats can say who added
-- what to a playlist and when. A list record carries no time per item, so
-- triggers stamp it for every writer (stream projector, snapshot reconciler,
-- repair). Members that arrive with the list itself, in the transaction that
-- first indexes it, get the list's createdAt (a repo plyr is catching up on);
-- a track that joins later, an empty list's first tracks included, gets the
-- moment plyr indexed it. Rows are never moved, so re-projecting a version
-- keeps the first time, and a track taken out and put back keeps its first
-- add. This is plyr's own observation, like play counts: the ingester's
-- projection owns it, and a replay into empty tables dates every member by
-- its list's createdAt, which is the best the records themselves can say.
CREATE TABLE plyr_index.list_member_adds (
    list_uri TEXT NOT NULL CHECK (list_uri LIKE 'at://%'),
    track_uri TEXT NOT NULL,
    added_at_us BIGINT NOT NULL CHECK (added_at_us >= 0),
    PRIMARY KEY (list_uri, track_uri)
);

CREATE INDEX ix_list_member_adds_added ON plyr_index.list_member_adds (added_at_us);

-- the transaction that first indexed each list
CREATE TABLE plyr_index.list_first_seen (
    list_uri TEXT PRIMARY KEY CHECK (list_uri LIKE 'at://%'),
    seen_at TIMESTAMPTZ NOT NULL
);

CREATE FUNCTION plyr_index.stamp_list_first_seen() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
BEGIN
    INSERT INTO list_first_seen (list_uri, seen_at)
    SELECT record_uri, now() FROM new_lists
    ON CONFLICT (list_uri) DO UPDATE SET seen_at = excluded.seen_at;
    RETURN NULL;
END
$$;

CREATE TRIGGER list_records_stamp_first_seen
    AFTER INSERT ON plyr_index.list_records
    REFERENCING NEW TABLE AS new_lists
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.stamp_list_first_seen();

CREATE FUNCTION plyr_index.stamp_list_member_adds() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
DECLARE
    now_us BIGINT := (extract(epoch FROM clock_timestamp()) * 1000000)::bigint;
BEGIN
    INSERT INTO list_member_adds (list_uri, track_uri, added_at_us)
    SELECT added.list_uri, added.track_uri,
        CASE WHEN seen.seen_at = now() AND list.record_created_at_us >= 0
            THEN LEAST(list.record_created_at_us, now_us)
            ELSE now_us
        END
    FROM (SELECT DISTINCT list_uri, track_uri FROM new_members) AS added
    LEFT JOIN list_first_seen AS seen ON seen.list_uri = added.list_uri
    LEFT JOIN list_records AS list ON list.record_uri = added.list_uri
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$$;

CREATE TRIGGER list_members_stamp_adds
    AFTER INSERT ON plyr_index.list_members
    REFERENCING NEW TABLE AS new_members
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.stamp_list_member_adds();

-- lists already indexed count as seen; their members are dated by createdAt
INSERT INTO plyr_index.list_first_seen (list_uri, seen_at)
SELECT record_uri, timestamptz 'epoch' FROM plyr_index.list_records
ON CONFLICT DO NOTHING;

INSERT INTO plyr_index.list_member_adds (list_uri, track_uri, added_at_us)
SELECT DISTINCT m.list_uri, m.track_uri, COALESCE(r.record_created_at_us, r.indexed_at_us)
FROM plyr_index.list_members AS m
JOIN plyr_index.list_records AS r ON r.record_uri = m.list_uri
WHERE COALESCE(r.record_created_at_us, r.indexed_at_us) >= 0
ON CONFLICT DO NOTHING;

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT ON plyr_index.list_member_adds, plyr_index.list_first_seen TO plyr_zig_canary;
    END IF;
END
$grants$;
