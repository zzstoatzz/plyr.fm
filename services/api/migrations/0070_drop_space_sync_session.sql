-- plyr's space syncer reads as itself, with a client attestation and no
-- account (src/internal/space/sync_client.zig), so the sync account's OAuth
-- sign-in from 0069 is gone. It was never completed: both tables are empty.

DROP TABLE IF EXISTS plyr_space.sync_oauth_requests;
DROP TABLE IF EXISTS plyr_space.sync_session;
DROP SCHEMA IF EXISTS plyr_space;
