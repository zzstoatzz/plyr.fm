WITH closed AS (
  SELECT subject_uri, max(id) AS id FROM plyr_moderation.events
  WHERE action = ANY('{acknowledged,override_allow,override_exclude}') GROUP BY subject_uri
), waiting AS (
  SELECT e.subject_uri, max(e.id) AS newest, min(e.id) AS first
  FROM plyr_moderation.events e LEFT JOIN closed c ON c.subject_uri = e.subject_uri
  WHERE e.action = ANY('{reported,flagged_by_scan,flagged_by_rule,reopened}') AND e.id > coalesce(c.id, 0)
  GROUP BY e.subject_uri
)
SELECT w.subject_uri, w.first, w.newest, v.rule, v.verdict, v.mode, v.note FROM waiting w
LEFT JOIN plyr_moderation.rule_verdicts v ON v.subject_uri = w.subject_uri AND v.opening_id = w.newest
ORDER BY w.newest LIMIT $1
