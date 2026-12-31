WHERE (r.ready_at_us, r.record_uri) > ($2, $3) AND r.ready_at_us <= $4
ORDER BY r.ready_at_us, r.record_uri
LIMIT $5
