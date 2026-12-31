INSERT INTO plyr_moderation.uploads (record_uri, owner_did, seen_at_us, counted)
VALUES ($1, $2, $3, $4) ON CONFLICT (record_uri) DO NOTHING
