SELECT e.id, e.subject_uri, e.action, e.actor, e.reason_type, e.reason,
       coalesce(t.title, l.name, si.display_name),
       coalesce(t.artist_name, oi.display_name), ri.display_name, l.list_type,
       NOT EXISTS (
           SELECT 1 FROM plyr_moderation.events c
           WHERE c.subject_uri = e.subject_uri AND c.id > e.id
             AND c.action IN ('acknowledged', 'override_allow', 'override_exclude')
       ),
       (SELECT v.note FROM plyr_moderation.rule_verdicts v
        WHERE v.subject_uri = e.subject_uri AND v.rule = 'triage' AND v.opening_id >= e.id
        ORDER BY v.opening_id DESC LIMIT 1)
FROM plyr_moderation.events e
LEFT JOIN plyr_index.track_records t ON t.record_uri = e.subject_uri AND NOT t.deleted
LEFT JOIN plyr_index.list_records l ON l.record_uri = e.subject_uri AND NOT l.deleted
LEFT JOIN plyr_index.actor_identities si ON si.did = e.subject_uri
LEFT JOIN plyr_index.actor_identities oi ON oi.did = coalesce(t.owner_did, l.owner_did)
LEFT JOIN plyr_index.actor_identities ri ON ri.did = e.actor
WHERE e.id > $1 AND e.action = ANY($2)
  AND e.created_at < clock_timestamp() - make_interval(secs => $3)
ORDER BY e.id LIMIT $4
