-- A like's subject cid is the track record's cid when the like was made, so
-- the like still names the same track after its artist edits it. Counting per
-- (uri, cid) dropped every like made before an edit: the track showed fewer
-- likes than people who liked it, and your own heart stayed filled beside a
-- count of 0. Count distinct likers per track uri instead.

DROP TRIGGER like_records_inserted_counts ON plyr_index.like_records;
DROP TRIGGER like_records_updated_counts ON plyr_index.like_records;
DROP TRIGGER like_records_deleted_counts ON plyr_index.like_records;
DROP TRIGGER account_availability_refresh_counts ON plyr_index.account_availability;
DROP TRIGGER like_records_reset_counts ON plyr_index.like_records;
DROP TRIGGER account_availability_reset_counts ON plyr_index.account_availability;
DROP FUNCTION plyr_index.like_records_refresh_counts();
DROP FUNCTION plyr_index.account_availability_refresh_counts();
DROP FUNCTION plyr_index.track_like_counts_reset();
DROP FUNCTION plyr_index.refresh_like_counts(TEXT[], TEXT[], TEXT[]);
DROP TABLE plyr_index.track_like_counts;

CREATE TABLE plyr_index.track_like_counts (
    collection TEXT NOT NULL,
    subject_uri TEXT NOT NULL,
    like_count BIGINT NOT NULL,
    PRIMARY KEY (collection, subject_uri),
    CONSTRAINT ck_track_like_counts_nonnegative CHECK (like_count >= 0)
);

CREATE INDEX ix_like_records_collection_subject_live
    ON plyr_index.like_records (collection, subject_uri)
    WHERE NOT deleted;

CREATE FUNCTION plyr_index.refresh_like_counts(
    collections TEXT[], uris TEXT[]
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
BEGIN
    INSERT INTO track_like_counts (collection, subject_uri, like_count)
    SELECT DISTINCT k.collection, k.subject_uri, 0
    FROM unnest(collections, uris) AS k (collection, subject_uri)
    ORDER BY 1, 2
    ON CONFLICT DO NOTHING;
    -- key order, so two statements over overlapping subjects cannot deadlock
    -- here; under READ COMMITTED the recount below then sees every like
    -- committed before the locks were granted
    PERFORM 1
    FROM track_like_counts AS c
    JOIN unnest(collections, uris) AS k (collection, subject_uri)
      ON k.collection = c.collection AND k.subject_uri = c.subject_uri
    ORDER BY c.collection, c.subject_uri
    FOR UPDATE OF c;
    UPDATE track_like_counts AS c
    SET like_count = (
        SELECT count(DISTINCT likes.owner_did)
        FROM like_records AS likes
        JOIN account_availability AS liker
          ON liker.repo_did = likes.owner_did AND liker.available
        WHERE likes.collection = c.collection
          AND likes.subject_uri = c.subject_uri
          AND NOT likes.deleted
    )
    FROM (
        SELECT DISTINCT collection, subject_uri
        FROM unnest(collections, uris) AS k (collection, subject_uri)
    ) AS k
    WHERE k.collection = c.collection AND k.subject_uri = c.subject_uri;
END
$$;

CREATE FUNCTION plyr_index.like_records_refresh_counts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
DECLARE
    collections TEXT[];
    uris TEXT[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT array_agg(collection), array_agg(subject_uri)
        INTO collections, uris
        FROM (SELECT DISTINCT collection, subject_uri FROM new_rows
              WHERE subject_uri IS NOT NULL) AS changed;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT array_agg(collection), array_agg(subject_uri)
        INTO collections, uris
        FROM (SELECT DISTINCT collection, subject_uri FROM old_rows
              WHERE subject_uri IS NOT NULL) AS changed;
    ELSE
        SELECT array_agg(collection), array_agg(subject_uri)
        INTO collections, uris
        FROM (SELECT collection, subject_uri FROM old_rows WHERE subject_uri IS NOT NULL
              UNION
              SELECT collection, subject_uri FROM new_rows WHERE subject_uri IS NOT NULL
             ) AS changed;
    END IF;
    IF collections IS NOT NULL THEN
        PERFORM refresh_like_counts(collections, uris);
    END IF;
    RETURN NULL;
END
$$;

CREATE FUNCTION plyr_index.account_availability_refresh_counts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
DECLARE
    collections TEXT[];
    uris TEXT[];
BEGIN
    SELECT array_agg(collection), array_agg(subject_uri)
    INTO collections, uris
    FROM (
        SELECT DISTINCT likes.collection, likes.subject_uri
        FROM like_records AS likes
        WHERE likes.owner_did = CASE WHEN TG_OP = 'DELETE' THEN OLD.repo_did ELSE NEW.repo_did END
          AND NOT likes.deleted
    ) AS liked;
    IF collections IS NOT NULL THEN
        PERFORM refresh_like_counts(collections, uris);
    END IF;
    RETURN NULL;
END
$$;

CREATE FUNCTION plyr_index.track_like_counts_reset() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
BEGIN
    TRUNCATE track_like_counts;
    INSERT INTO track_like_counts (collection, subject_uri, like_count)
    SELECT likes.collection, likes.subject_uri, count(DISTINCT likes.owner_did)
    FROM like_records AS likes
    JOIN account_availability AS liker
      ON liker.repo_did = likes.owner_did AND liker.available
    WHERE NOT likes.deleted AND likes.subject_uri IS NOT NULL
    GROUP BY likes.collection, likes.subject_uri;
    RETURN NULL;
END
$$;

CREATE TRIGGER like_records_inserted_counts
    AFTER INSERT ON plyr_index.like_records
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.like_records_refresh_counts();
CREATE TRIGGER like_records_updated_counts
    AFTER UPDATE ON plyr_index.like_records
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.like_records_refresh_counts();
CREATE TRIGGER like_records_deleted_counts
    AFTER DELETE ON plyr_index.like_records
    REFERENCING OLD TABLE AS old_rows
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.like_records_refresh_counts();
CREATE TRIGGER account_availability_refresh_counts
    AFTER INSERT OR DELETE OR UPDATE OF available ON plyr_index.account_availability
    FOR EACH ROW EXECUTE FUNCTION plyr_index.account_availability_refresh_counts();
CREATE TRIGGER like_records_reset_counts
    AFTER TRUNCATE ON plyr_index.like_records
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.track_like_counts_reset();
CREATE TRIGGER account_availability_reset_counts
    AFTER TRUNCATE ON plyr_index.account_availability
    FOR EACH STATEMENT EXECUTE FUNCTION plyr_index.track_like_counts_reset();

INSERT INTO plyr_index.track_like_counts (collection, subject_uri, like_count)
SELECT likes.collection, likes.subject_uri, count(DISTINCT likes.owner_did)
FROM plyr_index.like_records AS likes
JOIN plyr_index.account_availability AS liker
  ON liker.repo_did = likes.owner_did AND liker.available
WHERE NOT likes.deleted AND likes.subject_uri IS NOT NULL
GROUP BY likes.collection, likes.subject_uri;
