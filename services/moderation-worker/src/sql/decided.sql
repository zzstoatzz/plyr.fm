SELECT DISTINCT r.reason_type FROM plyr_moderation.events r
WHERE r.subject_uri = $1 AND r.action = 'reported' AND r.id < $2 AND r.reason_type IS NOT NULL
  AND (SELECT c.actor FROM plyr_moderation.events c
       WHERE c.subject_uri = r.subject_uri AND c.id > r.id AND c.action = ANY('{acknowledged,override_allow,override_exclude}')
       ORDER BY c.id LIMIT 1) NOT LIKE 'rule:%'
