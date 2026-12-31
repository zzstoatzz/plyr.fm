INSERT INTO plyr_moderation.image_scans (record_uri, record_cid, image_url, violations)
VALUES ($1, $2, $3, $4)
ON CONFLICT (record_uri, image_url) DO NOTHING
