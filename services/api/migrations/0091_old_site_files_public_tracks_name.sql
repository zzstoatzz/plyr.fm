-- Most public tracks still play from the first plyr.fm's bucket, at
-- https://audio.plyr.fm/audio/{name}. The audio worker answers for that address
-- too now, so those files are kept track of like the rest, as 'old/{name}'.
-- Otherwise the function is 0090's.
CREATE OR REPLACE FUNCTION plyr_catalog.file_keys(blob_cid TEXT, audio_url TEXT) RETURNS TEXT[]
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT COALESCE(array_agg(DISTINCT key), '{}') FROM (
        SELECT 'audio/' || blob_cid AS key WHERE blob_cid ~ '^b[a-z2-7]{58}$'
        UNION ALL
        SELECT (regexp_match(served.url,
            '^https://(?:media[.]plyr[.]fm|plyr-next-audio[.][a-z0-9-]+[.]workers[.]dev)/(audio/b[a-z2-7]{58}|media/[a-f0-9]{64}/[0-9a-f-]{36})(?:[/?#]|$)'))[1]
        FROM (
            SELECT audio_url AS url
            UNION ALL
            SELECT origin_url FROM plyr_catalog.legacy_audio_copies WHERE legacy_url = audio_url
        ) AS served
        UNION ALL
        -- records written before the domain name the bucket's first address, which plays from the domain
        SELECT 'old/' || (regexp_match(audio_url,
            '^https://(?:audio[.]plyr[.]fm|pub-d4ed8a1e39d44dac85263d86ad5676fd[.]r2[.]dev)/audio/([0-9a-zA-Z_-]{1,64}[.][0-9a-z]{2,5})(?:[?#]|$)'))[1]
    ) AS named WHERE key IS NOT NULL
$$;

INSERT INTO plyr_catalog.track_files (record_uri, file_key, owner_did, left_behind)
SELECT t.record_uri, key, t.owner_did, NOT COALESCE(a.available, FALSE)
FROM plyr_index.track_records AS t
LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = t.owner_did
CROSS JOIN LATERAL unnest(plyr_catalog.file_keys(t.audio_blob_cid, t.audio_url)) AS key
WHERE NOT t.deleted AND t.audio_space IS NULL AND t.support_gate_type IS NULL
ON CONFLICT DO NOTHING;
