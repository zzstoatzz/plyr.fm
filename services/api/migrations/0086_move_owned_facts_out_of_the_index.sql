-- plyr_index is meant to be a copy of public records that can be dropped and
-- read again from the network. These tables were in it but can't be: nobody's
-- repository holds a play, a moderator's decision, when a track joined a
-- playlist, which audio plyr.fm already holds, or what was imported from the
-- first plyr.fm. Each moves to the schema of what owns it. What stays is
-- records and what is measured from them.
--
-- Moving a table keeps its rows, indexes and grants; nothing is copied or
-- rewritten. A view stays under each old name, so servers from before this
-- keep reading and writing while the new ones start, and a rollback of the
-- code needs nothing here undone. A later migration drops the views.
--
CREATE SCHEMA plyr_catalog;

CREATE TEMP TABLE moves (name TEXT PRIMARY KEY, home TEXT NOT NULL) ON COMMIT DROP;
INSERT INTO moves VALUES
    -- plays
    ('track_metrics', 'plyr_playback'),
    ('play_receipts', 'plyr_playback'),
    ('play_cooldowns', 'plyr_playback'),
    ('legacy_play_counts', 'plyr_playback'),
    ('legacy_play_hours', 'plyr_playback'),
    -- decisions
    ('track_policies', 'plyr_moderation'),
    ('list_policies', 'plyr_moderation'),
    ('account_label_policies', 'plyr_moderation'),
    -- what plyr.fm knows about the catalog that no record says
    ('track_delivery_origins', 'plyr_catalog'),
    ('list_member_adds', 'plyr_catalog'),
    ('list_first_seen', 'plyr_catalog'),
    ('restored_artist_names', 'plyr_catalog'),
    ('legacy_track_links', 'plyr_catalog'),
    ('legacy_track_tags', 'plyr_catalog'),
    ('legacy_album_covers', 'plyr_catalog'),
    ('legacy_audio_copies', 'plyr_catalog');

-- Requests read several of these at once, in any order, so waiting for them one
-- by one deadlocks with the traffic. Take them all or let go and try again,
-- each wait too short for a request to notice.
DO $lock$
DECLARE
    every_table TEXT := (SELECT string_agg(format('plyr_index.%I', name), ', ' ORDER BY name) FROM moves);
BEGIN
    SET LOCAL lock_timeout = '50ms';
    FOR attempt IN 1..200 LOOP
        BEGIN
            EXECUTE 'LOCK TABLE ' || every_table || ' IN ACCESS EXCLUSIVE MODE';
            RETURN;
        EXCEPTION WHEN lock_not_available THEN
            PERFORM pg_sleep(0.05 + random() * 0.1);
        END;
    END LOOP;
    RAISE EXCEPTION 'the tables were never free at once; nothing changed, run it again';
END
$lock$;

DO $move$
DECLARE
    move RECORD;
    held RECORD;
BEGIN
    FOR move IN SELECT name, home FROM moves ORDER BY name LOOP
        EXECUTE format('ALTER TABLE plyr_index.%I SET SCHEMA %I', move.name, move.home);
        EXECUTE format('CREATE VIEW plyr_index.%1$I AS SELECT * FROM %2$I.%1$I', move.name, move.home);
        -- whoever could use the table can use it under both names
        FOR held IN
            SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(acl.grantee)) END AS role,
                string_agg(acl.privilege_type, ', ') AS privileges
            FROM pg_class AS c, aclexplode(c.relacl) AS acl
            WHERE c.oid = format('%I.%I', move.home, move.name)::regclass
              AND acl.grantee <> c.relowner
              AND acl.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
            GROUP BY acl.grantee
        LOOP
            EXECUTE format('GRANT USAGE ON SCHEMA %I TO %s', move.home, held.role);
            EXECUTE format('GRANT %s ON plyr_index.%I TO %s', held.privileges, move.name, held.role);
        END LOOP;
    END LOOP;
END
$move$;

-- the index's triggers note when a track joined a list; the notes live outside it
CREATE OR REPLACE FUNCTION plyr_index.stamp_list_first_seen() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
BEGIN
    INSERT INTO plyr_catalog.list_first_seen (list_uri, seen_at)
    SELECT record_uri, now() FROM new_lists
    ON CONFLICT (list_uri) DO UPDATE SET seen_at = excluded.seen_at;
    RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION plyr_index.stamp_list_member_adds() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, plyr_index AS $$
DECLARE
    now_us BIGINT := (extract(epoch FROM clock_timestamp()) * 1000000)::bigint;
BEGIN
    INSERT INTO plyr_catalog.list_member_adds (list_uri, track_uri, added_at_us)
    SELECT added.list_uri, added.track_uri,
        CASE WHEN seen.seen_at = now() AND list.record_created_at_us >= 0
            THEN LEAST(list.record_created_at_us, now_us)
            ELSE now_us
        END
    FROM (SELECT DISTINCT list_uri, track_uri FROM new_members) AS added
    LEFT JOIN plyr_catalog.list_first_seen AS seen ON seen.list_uri = added.list_uri
    LEFT JOIN list_records AS list ON list.record_uri = added.list_uri
    ON CONFLICT DO NOTHING;
    RETURN NULL;
END
$$;

-- 0081's record_play, in plays' own schema. The old name calls it.
CREATE FUNCTION plyr_playback.record_play(
    requested_occurrence UUID,
    requested_record TEXT,
    requested_listener BYTEA
) RETURNS TABLE (status TEXT, total BIGINT, counted BOOLEAN, window_seconds INTEGER)
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
    existing plyr_playback.play_receipts%ROWTYPE;
    duration BIGINT;
    current_total BIGINT;
    cooldown_seconds INTEGER;
    admitted BOOLEAN;
    observed_at TIMESTAMPTZ;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(requested_occurrence::TEXT, 71934));
    SELECT * INTO existing FROM plyr_playback.play_receipts
        WHERE occurrence = requested_occurrence;
    IF FOUND THEN
        IF existing.record_uri <> requested_record THEN
            RETURN QUERY SELECT 'conflict'::TEXT, NULL::BIGINT, FALSE, 0;
        ELSE
            RETURN QUERY SELECT 'duplicate'::TEXT, existing.play_count,
                existing.counted, existing.window_seconds;
        END IF;
        RETURN;
    END IF;

    SELECT v.duration_seconds, COALESCE(m.play_count, 0)
        INTO duration, current_total
        FROM plyr_index.track_records AS v
        JOIN plyr_index.account_availability AS aa
          ON aa.repo_did = v.owner_did AND aa.available
        LEFT JOIN plyr_moderation.track_policies AS pol ON pol.record_uri = v.record_uri
        LEFT JOIN plyr_playback.track_metrics AS m ON m.record_uri = v.record_uri
        WHERE v.record_uri = requested_record
          AND NOT v.deleted
          AND COALESCE(pol.visibility, 'public') <> 'private'
          AND (
            pol.moderation_decision IS NOT DISTINCT FROM 'allow'
            OR NOT (
              v.self_labels && ARRAY['copyright-violation']::TEXT[]
              OR COALESCE(pol.operator_labels, '[]'::JSONB) ?| ARRAY['copyright-violation']
            )
          );
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'not_found'::TEXT, NULL::BIGINT, FALSE, 0;
        RETURN;
    END IF;
    IF current_total < 0 OR duration < 0 THEN
        RAISE EXCEPTION 'corrupt play metrics';
    END IF;
    cooldown_seconds := GREATEST(30, LEAST(COALESCE(duration, 300), 3600))::INTEGER;
    observed_at := clock_timestamp();

    INSERT INTO plyr_playback.play_cooldowns AS c (listener_hash, record_uri, expires_at)
        VALUES (requested_listener, requested_record,
            observed_at + make_interval(secs => cooldown_seconds))
        ON CONFLICT (listener_hash, record_uri) DO UPDATE
            SET expires_at = EXCLUDED.expires_at
            WHERE c.expires_at <= observed_at
        RETURNING TRUE INTO admitted;
    admitted := COALESCE(admitted, FALSE);

    IF admitted THEN
        INSERT INTO plyr_playback.track_metrics AS m
            (record_uri, play_count, write_source, observed_at_us)
            VALUES (requested_record, 1, 'http_play',
                (extract(epoch FROM observed_at) * 1000000)::BIGINT)
            ON CONFLICT (record_uri) DO UPDATE
                SET play_count = m.play_count + 1,
                    write_source = EXCLUDED.write_source,
                    observed_at_us = EXCLUDED.observed_at_us
            RETURNING play_count INTO current_total;
    ELSE
        SELECT m.play_count INTO current_total FROM plyr_playback.track_metrics AS m
            WHERE m.record_uri = requested_record;
        current_total := COALESCE(current_total, 0);
    END IF;

    INSERT INTO plyr_playback.play_receipts
        (occurrence, record_uri, accepted_at, counted, play_count, window_seconds)
        VALUES (requested_occurrence, requested_record, observed_at,
            admitted, current_total, cooldown_seconds);
    DELETE FROM plyr_playback.play_cooldowns WHERE (listener_hash, record_uri) IN (
        SELECT c.listener_hash, c.record_uri FROM plyr_playback.play_cooldowns AS c
        WHERE c.expires_at <= observed_at ORDER BY c.expires_at
        LIMIT 32 FOR UPDATE SKIP LOCKED
    );

    RETURN QUERY SELECT CASE WHEN admitted THEN 'claimed' ELSE 'suppressed' END,
        current_total, admitted, cooldown_seconds;
END
$function$;

CREATE OR REPLACE FUNCTION plyr_index.record_play(
    requested_occurrence UUID,
    requested_record TEXT,
    requested_listener BYTEA
) RETURNS TABLE (status TEXT, total BIGINT, counted BOOLEAN, window_seconds INTEGER)
LANGUAGE sql
SET search_path = pg_catalog, pg_temp
AS 'SELECT * FROM plyr_playback.record_play($1, $2, $3)';

REVOKE ALL ON FUNCTION plyr_playback.record_play(UUID, TEXT, BYTEA) FROM PUBLIC;

DO $grants$
DECLARE
    held RECORD;
BEGIN
    FOR held IN
        SELECT pg_get_userbyid(acl.grantee) AS role
        FROM pg_proc AS p, aclexplode(p.proacl) AS acl
        WHERE p.oid = 'plyr_index.record_play(uuid, text, bytea)'::regprocedure
          AND acl.grantee NOT IN (0, p.proowner)
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION plyr_playback.record_play(UUID, TEXT, BYTEA) TO %I', held.role);
    END LOOP;
END
$grants$;

-- 0075's record_entry, writing decisions where they live now
CREATE OR REPLACE FUNCTION plyr_moderation.record_entry(
    p_subject TEXT, p_action TEXT, p_actor TEXT, p_reason TEXT, p_label_value TEXT, p_via TEXT
) RETURNS BIGINT
LANGUAGE plpgsql AS $fn$
DECLARE
    entry_id BIGINT;
    decision TEXT;
    collection TEXT := split_part(p_subject, '/', 4);
    now_us BIGINT := (extract(epoch FROM clock_timestamp()) * 1000000)::bigint;
BEGIN
    -- decisions on one subject apply in log order
    PERFORM pg_advisory_xact_lock(hashtext('moderation-subject:' || p_subject));
    INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason, label_value, via)
    VALUES (p_subject, p_action, p_actor, p_reason, p_label_value, p_via)
    RETURNING id INTO entry_id;

    IF p_action NOT IN ('override_allow', 'override_exclude', 'override_clear') OR p_subject NOT LIKE 'at://%' THEN
        RETURN entry_id;
    END IF;
    decision := CASE p_action WHEN 'override_allow' THEN 'allow' WHEN 'override_exclude' THEN 'exclude' END;

    IF collection LIKE '%.track' THEN
        IF decision IS NULL THEN
            DELETE FROM plyr_moderation.track_policies
            WHERE record_uri = p_subject AND visibility IS NULL AND jsonb_array_length(operator_labels) = 0;
            UPDATE plyr_moderation.track_policies SET
                moderation_decision = NULL,
                moderation_write_source = CASE WHEN jsonb_array_length(operator_labels) = 0 THEN NULL
                    ELSE moderation_write_source END,
                moderation_observed_at_us = CASE WHEN jsonb_array_length(operator_labels) = 0 THEN NULL
                    ELSE moderation_observed_at_us END
            WHERE record_uri = p_subject;
        ELSE
            INSERT INTO plyr_moderation.track_policies
                (record_uri, moderation_decision, moderation_write_source, moderation_observed_at_us)
            VALUES (p_subject, decision, 'moderation_log', now_us)
            ON CONFLICT (record_uri) DO UPDATE SET
                moderation_decision = EXCLUDED.moderation_decision,
                moderation_write_source = 'moderation_log',
                moderation_observed_at_us = EXCLUDED.moderation_observed_at_us;
        END IF;
    ELSIF collection LIKE '%.list' THEN
        IF decision IS NULL THEN
            DELETE FROM plyr_moderation.list_policies WHERE record_uri = p_subject;
        ELSE
            INSERT INTO plyr_moderation.list_policies
                (record_uri, moderation_decision, moderation_write_source, moderation_observed_at_us)
            VALUES (p_subject, decision, 'moderation_log', now_us)
            ON CONFLICT (record_uri) DO UPDATE SET
                moderation_decision = EXCLUDED.moderation_decision,
                moderation_write_source = 'moderation_log',
                moderation_observed_at_us = EXCLUDED.moderation_observed_at_us;
        END IF;
    END IF;
    RETURN entry_id;
END
$fn$;
