SELECT coalesce(max(substring(reason FROM '^([0-9]+) tracks')::int), 0) FROM plyr_moderation.events
WHERE subject_uri = $1 AND actor = 'rule:volume' AND action = 'flagged_by_rule'
  AND created_at > clock_timestamp() - interval '1 day'
