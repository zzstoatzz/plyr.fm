INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason)
SELECT $1, 'flagged_by_rule', 'rule:unscanned', $2
WHERE NOT EXISTS (SELECT 1 FROM plyr_moderation.events
                  WHERE subject_uri = $1 AND actor = 'rule:unscanned')
