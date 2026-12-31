SELECT e.id, e.subject_uri, e.action, e.reason, e.label_value,
       (SELECT p.action FROM plyr_moderation.events p
        WHERE p.subject_uri = e.subject_uri AND p.id < e.id
          AND p.action IN ('override_allow', 'override_exclude', 'override_clear')
        ORDER BY p.id DESC LIMIT 1)
FROM plyr_moderation.events e
WHERE e.id > $1 AND e.action = ANY($2)
  AND e.created_at < clock_timestamp() - make_interval(secs => $3)
ORDER BY e.id LIMIT $4
