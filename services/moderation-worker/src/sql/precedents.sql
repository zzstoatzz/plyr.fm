SELECT coalesce(t.title, l.name, a.display_name, d.subject_uri), coalesce(t.artist_name, oi.display_name, ''),
  (SELECT string_agg(coalesce(o.reason, o.reason_type, o.action), ' | ' ORDER BY o.id) FROM plyr_moderation.events o
   WHERE o.subject_uri = d.subject_uri AND o.id < d.id AND o.action = ANY('{reported,flagged_by_scan,flagged_by_rule,reopened}')
     AND o.id > coalesce((SELECT max(p.id) FROM plyr_moderation.events p WHERE p.subject_uri = d.subject_uri
       AND p.id < d.id AND p.action = ANY('{acknowledged,override_allow,override_exclude}')), 0)),
  d.action,
  CASE WHEN d.action IN ('override_clear', 'reopened') AND (
    SELECT r.actor FROM plyr_moderation.events r WHERE r.subject_uri = d.subject_uri AND r.id < d.id
      AND r.action = ANY('{acknowledged,override_allow,override_exclude}') ORDER BY r.id DESC LIMIT 1) = 'rule:triage'
    THEN 'a person, undoing your earlier answer,' ELSE 'a person' END,
  d.reason
FROM plyr_moderation.events d
LEFT JOIN plyr_index.track_records t ON t.record_uri = d.subject_uri
LEFT JOIN plyr_index.list_records l ON l.record_uri = d.subject_uri
LEFT JOIN plyr_index.actor_identities a ON a.did = d.subject_uri
LEFT JOIN plyr_index.actor_identities oi ON oi.did = t.owner_did
WHERE d.action IN ('acknowledged', 'override_allow', 'override_exclude', 'override_clear', 'reopened')
  AND d.actor NOT LIKE 'rule:%' AND d.actor NOT LIKE 'scan:%' AND d.subject_uri <> $1
  AND (d.subject_uri LIKE $2 OR d.subject_uri = $3
       OR EXISTS (SELECT 1 FROM plyr_moderation.events f WHERE f.subject_uri = d.subject_uri
                  AND f.action = 'flagged_by_scan' AND f.reason ILIKE ANY(ARRAY(SELECT jsonb_array_elements_text($4::jsonb))))
       OR d.id > (SELECT coalesce(max(id), 0) - 400 FROM plyr_moderation.events))
ORDER BY (d.subject_uri LIKE $2 OR d.subject_uri = $3) DESC, d.id DESC
LIMIT 30
