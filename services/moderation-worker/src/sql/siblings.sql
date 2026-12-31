WITH closed AS (
  SELECT subject_uri, max(id) AS id FROM plyr_moderation.events
  WHERE action = ANY('{acknowledged,override_allow,override_exclude}') AND (subject_uri = $1 OR subject_uri LIKE $2)
  GROUP BY subject_uri
)
SELECT coalesce(t.title, e.subject_uri), string_agg(coalesce(e.reason, e.reason_type, e.action), '; ' ORDER BY e.id)
FROM plyr_moderation.events e
LEFT JOIN closed c ON c.subject_uri = e.subject_uri
LEFT JOIN plyr_index.track_records t ON t.record_uri = e.subject_uri
WHERE (e.subject_uri = $1 OR e.subject_uri LIKE $2) AND e.subject_uri <> $3
  AND e.action = ANY('{reported,flagged_by_scan,flagged_by_rule,reopened}') AND e.id > coalesce(c.id, 0)
GROUP BY e.subject_uri, t.title ORDER BY min(e.id) LIMIT 20
