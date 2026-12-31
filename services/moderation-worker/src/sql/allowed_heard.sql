WITH latest AS (
  SELECT DISTINCT ON (subject_uri) subject_uri, id, action, actor FROM plyr_moderation.events
  WHERE subject_uri LIKE $1 AND subject_uri <> $2
    AND action IN ('acknowledged', 'override_allow', 'override_exclude', 'override_clear', 'reopened')
  ORDER BY subject_uri, id DESC
)
SELECT f.reason FROM plyr_moderation.events f JOIN latest l USING (subject_uri)
WHERE l.action = 'override_allow' AND l.actor NOT LIKE 'rule:%'
  AND f.action = 'flagged_by_scan' AND f.actor = 'scan:audd'
  -- only the review the person allowed: flags after it are nobody's decision yet
  AND f.id < l.id
  AND f.id > coalesce((SELECT max(p.id) FROM plyr_moderation.events p WHERE p.subject_uri = l.subject_uri
    AND p.id < l.id AND p.action IN ('acknowledged', 'override_allow', 'override_exclude')), 0)
