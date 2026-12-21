-- Which version of plyr.fm's terms each account accepted, and when. This is
-- plyr's own record of an agreement with an account, kept even if the account
-- later deletes everything on its PDS, so it lives here and not in a record.
-- Rows are only ever added: accepting a version again keeps the first time,
-- and a new version adds a row beside the old ones. `source` 'legacy' marks
-- acceptances copied from the old plyr.fm, whose version is the terms date in
-- force when they were accepted.

CREATE SCHEMA IF NOT EXISTS plyr_account;

CREATE TABLE plyr_account.terms_acceptances (
    owner_did TEXT NOT NULL CHECK (owner_did LIKE 'did:%' AND length(owner_did) <= 512),
    version TEXT NOT NULL CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
    accepted_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    source TEXT NOT NULL CHECK (source IN ('web', 'ios', 'legacy')),
    PRIMARY KEY (owner_did, version)
);

DO $grants$
BEGIN
    -- the coordinator's login adds rows; nothing the services run may change or remove one
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_next_writer') THEN
        GRANT USAGE ON SCHEMA plyr_account TO plyr_next_writer;
        GRANT SELECT, INSERT ON plyr_account.terms_acceptances TO plyr_next_writer;
        REVOKE UPDATE, DELETE, TRUNCATE ON plyr_account.terms_acceptances FROM plyr_next_writer;
    END IF;
END
$grants$;
