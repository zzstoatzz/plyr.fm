WITH closed AS (SELECT subject_uri, max(id) AS id
FROM plyr_moderation.events
WHERE action IN ('acknowledged', 'override_allow', 'override_exclude')
GROUP BY subject_uri) SELECT count(DISTINCT e.subject_uri)
FROM plyr_moderation.events e
LEFT JOIN closed c ON c.subject_uri = e.subject_uri
WHERE e.action = ANY($1)
AND e.id > coalesce(c.id, 0)
