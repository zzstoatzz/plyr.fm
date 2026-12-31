JOIN plyr_moderation.scan_holds h ON h.record_uri = r.record_uri
WHERE h.retry_at_us <= $2
ORDER BY h.held_at, r.record_uri
LIMIT $3
