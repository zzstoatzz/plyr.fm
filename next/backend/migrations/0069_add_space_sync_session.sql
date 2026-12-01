-- The OAuth session plyr's space consumer mints delegation tokens with
-- (src/internal/space/sync_oauth.zig). A space host only mints a delegation
-- for an OAuth session holding a `space:` read scope, so the sync account
-- signs in once at /oauth/space-sync/start and the consumer keeps the session
-- refreshed. Both tables hold only values sealed under a key derived from the
-- client signing key.

CREATE SCHEMA IF NOT EXISTS plyr_space;

-- sign-ins begun and not yet finished, by the digest of their `state`
CREATE TABLE IF NOT EXISTS plyr_space.sync_oauth_requests (
    state_digest BYTEA PRIMARY KEY CHECK (octet_length(state_digest) = 32),
    sealed BYTEA NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_sync_oauth_requests_expires_at ON plyr_space.sync_oauth_requests (expires_at);

-- the held session; its refresh token rotates on every refresh
CREATE TABLE IF NOT EXISTS plyr_space.sync_session (
    did TEXT PRIMARY KEY CHECK (did LIKE 'did:%'),
    scope TEXT NOT NULL,
    sealed BYTEA NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- the api begins and finishes the sign-in; the consumer (worker login) refreshes
DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT USAGE ON SCHEMA plyr_space TO plyr_zig_canary;
        GRANT SELECT, INSERT, DELETE ON plyr_space.sync_oauth_requests TO plyr_zig_canary;
        GRANT SELECT, INSERT, UPDATE ON plyr_space.sync_session TO plyr_zig_canary;
    END IF;
END
$grants$;
