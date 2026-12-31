WITH ready AS (
    SELECT t.record_uri, t.record_cid, t.owner_did, t.title, t.artist_name, t.record_created_at_us,
           coalesce(d.origin_url, t.audio_url) AS audio_url,
           greatest(t.indexed_at_us, coalesce(d.observed_at_us, 0)) AS ready_at_us,
           t.indexed_at_us,
           t.audio_blob_cid IS NOT NULL AND d.origin_url IS NULL
             AND NOT coalesce(t.audio_url LIKE ANY(ARRAY['https://audio.plyr.fm/%','https://pub-d4ed8a1e39d44dac85263d86ad5676fd.r2.dev/%','https://plyr-next-audio.n8-3e9.workers.dev/%','https://media.plyr.fm/%']), false) AS awaiting_copy,
           coalesce(t.duration_seconds, (SELECT m.duration_seconds FROM plyr_index.track_measured_durations m
                                         WHERE m.record_uri = t.record_uri AND m.record_cid = t.record_cid)) AS duration
    FROM plyr_index.track_records t
    LEFT JOIN plyr_index.track_delivery_origins d
      ON d.record_uri = t.record_uri AND d.artifact_cid = t.audio_blob_cid
     AND d.service = 'r2' AND d.verification = 'verified_blob_cid'
    WHERE NOT t.deleted AND t.collection = $1
)
SELECT r.record_uri, r.record_cid, r.owner_did, r.title, r.audio_url, r.ready_at_us,
       coalesce(a.handle, ''), coalesce(a.display_name, ''),
       EXISTS (SELECT 1 FROM plyr_moderation.scans s
               WHERE s.record_uri = r.record_uri AND s.audio_url = r.audio_url),
       least(greatest(coalesce(r.duration, 0), 0), 86400)::int,
       0,
       coalesce(r.artist_name, ''),
       r.record_created_at_us,
       r.awaiting_copy
FROM ready r
LEFT JOIN plyr_index.actor_identities a ON a.did = r.owner_did
