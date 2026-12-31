DELETE FROM plyr_moderation.scan_holds h
WHERE NOT EXISTS (SELECT 1 FROM plyr_index.track_records t
                  WHERE t.record_uri = h.record_uri AND t.collection = $1 AND NOT t.deleted)
