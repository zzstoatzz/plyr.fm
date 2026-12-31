SELECT count(*) FROM plyr_moderation.uploads
WHERE owner_did = $1 AND counted AND seen_at_us > $2 AND record_uri <> $3
