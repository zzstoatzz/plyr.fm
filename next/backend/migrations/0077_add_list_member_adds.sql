-- When each track first showed up in each list, so stats can say who added
-- what to a playlist and when. A list record carries no time per item, so a
-- trigger on list_members stamps it for every writer (stream projector,
-- snapshot reconciler, repair). The members of a list seen for the first time
-- get the list's own createdAt; a track that joins a list already seen gets
-- the moment plyr indexed it. Rows are never moved, so re-projecting a version
-- keeps the first time. A replay into an empty table dates every member by its
-- list's createdAt, which is the best the records themselves can say.
CREATE TABLE plyr_index.list_member_adds (
    list_uri TEXT NOT NULL CHECK (list_uri LIKE 'at://%'),
    track_uri TEXT NOT NULL,
    added_at_us BIGINT NOT NULL CHECK (added_at_us >= 0),
    PRIMARY KEY (list_uri, track_uri)
);

CREATE INDEX ix_list_member_adds_added ON plyr_index.list_member_adds (added_at_us);

CREATE FUNCTION plyr_index.stamp_list_member_adds() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
BEGIN
    INSERT INTO list_member_adds (list_uri, track_uri, added_at_us)
    SELECT added.list_uri, added.track_uri,
        CASE WHEN EXISTS (SELECT 1 FROM list_member_adds AS seen WHERE seen.list_uri = added.list_uri)
            THEN (extract(epoch FROM clock_timestamp()) * 1000000)::bigint
            ELSE COALESCE(LEAST(list.record_created_at_us, (extract(epoch FROM clock_timestamp()) * 1000000)::bigint),
                (extract(epoch FROM clock_timestamp()) * 1000000)::bigint)
        END
    FROM (SELECT DISTINCT list_uri, track_uri FROM new_members) AS added
    LEFT JOIN list_records AS list ON list.record_uri = added.list_uri
    WHERE COALESCE(list.record_created_at_us, 0) >= 0
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$$;

CREATE TRIGGER list_members_stamp_adds
    AFTER INSERT ON plyr_index.list_members
    REFERENCING NEW TABLE AS new_members
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.stamp_list_member_adds();

-- the members already projected are dated by their list's createdAt
INSERT INTO plyr_index.list_member_adds (list_uri, track_uri, added_at_us)
SELECT DISTINCT m.list_uri, m.track_uri, COALESCE(r.record_created_at_us, r.indexed_at_us)
FROM plyr_index.list_members AS m
JOIN plyr_index.list_records AS r ON r.record_uri = m.list_uri
WHERE COALESCE(r.record_created_at_us, r.indexed_at_us) >= 0
ON CONFLICT DO NOTHING;

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT ON plyr_index.list_member_adds TO plyr_zig_canary;
    END IF;
END
$grants$;
