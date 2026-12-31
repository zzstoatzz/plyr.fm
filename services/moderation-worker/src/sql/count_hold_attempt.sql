UPDATE plyr_moderation.scan_holds SET attempts = attempts + 1 WHERE record_uri = $1 RETURNING attempts
