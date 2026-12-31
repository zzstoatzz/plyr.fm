INSERT INTO plyr_moderation.scan_holds (record_uri, owner_did, retry_at_us)
VALUES ($1, $2, plyr_quota.window_end_us('scan_seconds'))
ON CONFLICT (record_uri) DO UPDATE SET retry_at_us = EXCLUDED.retry_at_us
