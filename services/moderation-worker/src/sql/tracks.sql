SELECT title, artist_name FROM plyr_index.track_records
WHERE owner_did = $1 AND NOT deleted ORDER BY title LIMIT 60
