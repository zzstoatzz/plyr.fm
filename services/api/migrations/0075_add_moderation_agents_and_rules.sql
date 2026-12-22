-- Agents and written rules in moderation.
--
-- An operator's agent (an MCP client) acts with an agent key the operator
-- made while signed in: its decisions are recorded as that operator, with
-- `via` naming the key. The rules runner (next/services/moderation) closes
-- the obvious cases under rules written in its rules.toml, recording itself
-- as `rule:<name>`, and leaves a verdict on every open item it judged:
-- what a rule did, would do (dry run), or why it is handed to a person.
-- Decisions from the api and the runner go through one function, so the log
-- and what listeners see cannot disagree whoever decided.

ALTER TABLE plyr_moderation.events ADD COLUMN IF NOT EXISTS via TEXT
    CHECK (via IS NULL OR length(via) BETWEEN 1 AND 64);

-- `reopened`: a person asked to look again at something already closed
ALTER TABLE plyr_moderation.events DROP CONSTRAINT IF EXISTS events_action_check;
ALTER TABLE plyr_moderation.events ADD CONSTRAINT events_action_check CHECK (action IN (
    'reported', 'flagged_by_scan', 'flagged_by_rule', 'reopened',
    'acknowledged', 'override_allow', 'override_exclude', 'override_clear',
    'label_applied', 'label_negated'
));

CREATE TABLE IF NOT EXISTS plyr_moderation.agent_keys (
    id BIGSERIAL PRIMARY KEY,
    operator_did TEXT NOT NULL CHECK (operator_did LIKE 'did:%' AND length(operator_did) <= 512),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
    -- sha-256 of the key, hex; the key itself is shown once and never kept
    key_hash TEXT NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS ix_moderation_agent_keys_operator
    ON plyr_moderation.agent_keys (operator_did, id);

CREATE TABLE IF NOT EXISTS plyr_moderation.rule_verdicts (
    subject_uri TEXT NOT NULL,
    -- the newest entry that opened the review this verdict judged
    opening_id BIGINT NOT NULL REFERENCES plyr_moderation.events (id),
    rule TEXT NOT NULL CHECK (rule ~ '^[a-z][a-z_]{0,63}$'),
    verdict TEXT NOT NULL CHECK (verdict IN ('acknowledged', 'override_allow', 'override_exclude', 'hand_off')),
    mode TEXT NOT NULL CHECK (mode IN ('dry_run', 'on')),
    note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 500),
    -- the decision it recorded, when the rule is on
    event_id BIGINT REFERENCES plyr_moderation.events (id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (subject_uri, opening_id),
    CHECK ((event_id IS NOT NULL) = (mode = 'on' AND verdict <> 'hand_off'))
);

CREATE INDEX IF NOT EXISTS ix_moderation_rule_verdicts_created
    ON plyr_moderation.rule_verdicts (created_at);

-- One decision (or other non-label entry) and its projection, in the
-- caller's transaction. A track or list decision lands on its policy row;
-- `override_clear` takes it off again. Labels are signed by the api and
-- added beside the entry this returns.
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
            DELETE FROM plyr_index.track_policies
            WHERE record_uri = p_subject AND visibility IS NULL AND jsonb_array_length(operator_labels) = 0;
            UPDATE plyr_index.track_policies SET
                moderation_decision = NULL,
                moderation_write_source = CASE WHEN jsonb_array_length(operator_labels) = 0 THEN NULL
                    ELSE moderation_write_source END,
                moderation_observed_at_us = CASE WHEN jsonb_array_length(operator_labels) = 0 THEN NULL
                    ELSE moderation_observed_at_us END
            WHERE record_uri = p_subject;
        ELSE
            INSERT INTO plyr_index.track_policies
                (record_uri, moderation_decision, moderation_write_source, moderation_observed_at_us)
            VALUES (p_subject, decision, 'moderation_log', now_us)
            ON CONFLICT (record_uri) DO UPDATE SET
                moderation_decision = EXCLUDED.moderation_decision,
                moderation_write_source = 'moderation_log',
                moderation_observed_at_us = EXCLUDED.moderation_observed_at_us;
        END IF;
    ELSIF collection LIKE '%.list' THEN
        IF decision IS NULL THEN
            DELETE FROM plyr_index.list_policies WHERE record_uri = p_subject;
        ELSE
            INSERT INTO plyr_index.list_policies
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

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT, INSERT, UPDATE ON plyr_moderation.agent_keys TO plyr_zig_canary;
        GRANT USAGE ON SEQUENCE plyr_moderation.agent_keys_id_seq TO plyr_zig_canary;
        GRANT SELECT ON plyr_moderation.rule_verdicts TO plyr_zig_canary;
        GRANT EXECUTE ON FUNCTION plyr_moderation.record_entry(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO plyr_zig_canary;
    END IF;
END
$grants$;
