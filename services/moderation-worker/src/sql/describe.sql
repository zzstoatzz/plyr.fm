SELECT
  CASE WHEN $1 LIKE 'did:%' THEN true
       ELSE EXISTS (SELECT 1 FROM plyr_index.track_records WHERE record_uri = $1 AND NOT deleted)
         OR EXISTS (SELECT 1 FROM plyr_index.list_records WHERE record_uri = $1 AND NOT deleted)
         OR EXISTS (SELECT 1 FROM plyr_index.comment_records WHERE record_uri = $1 AND NOT deleted) END,
  t.title, t.artist_name, oi.handle, oi.display_name,
  coalesce(m.duration_seconds, t.duration_seconds)
FROM (SELECT 1) one
LEFT JOIN plyr_index.track_records t ON t.record_uri = $1
LEFT JOIN plyr_index.track_measured_durations m ON m.record_uri = $1
LEFT JOIN plyr_index.actor_identities oi ON oi.did = $2
