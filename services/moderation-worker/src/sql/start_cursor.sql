INSERT INTO plyr_moderation.rule_cursors (name, indexed_at_us, record_uri)
VALUES ($1, $2, '') ON CONFLICT (name) DO NOTHING
