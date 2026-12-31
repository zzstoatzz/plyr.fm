INSERT INTO plyr_moderation.scans (record_uri, record_cid, audio_url, recordings_found)
VALUES ($1, $2, $3, $4)
ON CONFLICT (record_uri, audio_url) DO NOTHING
