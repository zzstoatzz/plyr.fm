UPDATE plyr_moderation.rule_cursors
SET indexed_at_us = $1, record_uri = $2, attempts = 0, updated_at = clock_timestamp()
WHERE name = $3
