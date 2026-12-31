UPDATE plyr_moderation.rule_cursors
SET attempts = attempts + 1, updated_at = clock_timestamp()
WHERE name = $1
RETURNING attempts
