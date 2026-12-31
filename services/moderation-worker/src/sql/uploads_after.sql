SELECT u.record_uri, t.title, coalesce(t.artist_name, a.display_name, u.owner_did), u.seen_at_us
FROM plyr_moderation.uploads u JOIN plyr_index.track_records t ON t.record_uri = u.record_uri
AND NOT t.deleted
LEFT JOIN plyr_index.track_policies p ON p.record_uri = u.record_uri
LEFT JOIN plyr_index.actor_identities a ON a.did = u.owner_did
WHERE u.counted
AND u.seen_at_us > $1
AND u.owner_did <> ALL($2)
AND coalesce(p.visibility, t.record_json->>'visibility', 'public') NOT IN ('unlisted', 'private')
ORDER BY u.seen_at_us, u.record_uri
