-- The address the Osprey rules worker last settled each track's audio at. Audio
-- hosted elsewhere is scanned when the worker first meets a track, so a track it
-- knows has to come with this to tell an edit that swaps the audio from one that
-- doesn't. NULL while the track is held for scan budget, or its blob isn't copied
-- yet: nothing has been settled.
ALTER TABLE plyr_moderation.uploads ADD COLUMN IF NOT EXISTS audio_url TEXT;

-- Tracks already walked are settled where they are. One the worker is still to
-- come to (past its cursor), or whose blob isn't copied, is left for it.
UPDATE plyr_moderation.uploads u
SET audio_url = coalesce(d.origin_url, t.audio_url)
FROM plyr_index.track_records t
LEFT JOIN plyr_index.track_delivery_origins d
  ON d.record_uri = t.record_uri AND d.artifact_cid = t.audio_blob_cid
 AND d.service = 'r2' AND d.verification = 'verified_blob_cid'
JOIN plyr_moderation.rule_cursors c ON c.name = 'tracks'
WHERE t.record_uri = u.record_uri AND u.audio_url IS NULL
  AND (t.audio_blob_cid IS NULL OR d.origin_url IS NOT NULL)
  AND (greatest(t.indexed_at_us, coalesce(d.observed_at_us, 0)), t.record_uri) <= (c.indexed_at_us, c.record_uri)
  AND NOT EXISTS (SELECT 1 FROM plyr_moderation.scan_holds h WHERE h.record_uri = t.record_uri);
