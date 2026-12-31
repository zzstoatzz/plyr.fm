SELECT id, action, actor, reason_type, reason FROM plyr_moderation.events
WHERE subject_uri = $1 AND id >= $2 AND id <= $3 AND action = ANY($4) ORDER BY id
