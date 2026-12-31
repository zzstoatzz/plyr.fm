UPDATE plyr_moderation.uploads SET audio_url = $1
WHERE record_uri = $2 AND audio_url IS DISTINCT FROM $1
