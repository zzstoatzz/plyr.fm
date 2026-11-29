-- State for the herald (next/services/herald), which posts from
-- @moderation.plyr.fm: moderation actions as they happen, and a daily list of
-- new uploads. The posts are public records, but which log entry or track each
-- one answers is not, and replaying the network cannot rebuild it.

-- how far through plyr_moderation.events the decision posts have got
CREATE TABLE IF NOT EXISTS plyr_moderation.herald_cursor (
    name TEXT PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 64),
    event_id BIGINT NOT NULL CHECK (event_id >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- every post made. A later decision about the same subject replies under the
-- newest one (subject_uri); a digest's thread hangs off its root.
CREATE TABLE IF NOT EXISTS plyr_moderation.herald_posts (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('decision', 'digest', 'digest_reply')),
    -- decisions: the subject (AT URI or DID); digests: the local day, yyyy-mm-dd
    subject_uri TEXT NOT NULL CHECK (length(subject_uri) BETWEEN 1 AND 512),
    event_id BIGINT REFERENCES plyr_moderation.events (id),
    uri TEXT NOT NULL CHECK (uri LIKE 'at://%'),
    cid TEXT NOT NULL,
    root_uri TEXT NOT NULL CHECK (root_uri LIKE 'at://%'),
    root_cid TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS ix_herald_posts_subject ON plyr_moderation.herald_posts (kind, subject_uri, id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_herald_posts_digest_day
    ON plyr_moderation.herald_posts (subject_uri) WHERE kind = 'digest';

-- each track or list appears in one digest only
CREATE TABLE IF NOT EXISTS plyr_moderation.herald_listed (
    record_uri TEXT PRIMARY KEY CHECK (record_uri LIKE 'at://%'),
    day TEXT NOT NULL,
    listed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- a digest's thread, written down with its root so a run that fails partway
-- through posts the rest next time instead of leaving a short thread
CREATE TABLE IF NOT EXISTS plyr_moderation.herald_digest_replies (
    day TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    -- [[text, link or null], ...]
    segments JSONB NOT NULL,
    posted_at TIMESTAMPTZ,
    PRIMARY KEY (day, position)
);
