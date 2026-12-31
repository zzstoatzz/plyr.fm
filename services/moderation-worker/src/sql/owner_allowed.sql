SELECT EXISTS (
  SELECT 1 FROM plyr_moderation.events
  WHERE action = 'override_allow' AND actor NOT LIKE 'rule:%' AND subject_uri LIKE $1
)
