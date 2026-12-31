SELECT substr(e.actor, 6), count(*), max(e.id)
FROM plyr_moderation.events e
WHERE e.id > $1
AND e.actor LIKE 'rule:%'
AND e.action IN ('acknowledged', 'override_allow', 'override_exclude')
AND e.created_at < clock_timestamp() - make_interval(secs => $2)
GROUP BY 1
ORDER BY 2 DESC, 1
