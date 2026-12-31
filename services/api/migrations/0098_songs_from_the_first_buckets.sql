-- A few songs from November 2025 name the buckets plyr.fm had before
-- audio.plyr.fm. The same files are there now (delivery/public_media.zig sends
-- them), so they are kept track of like the rest. Otherwise the function is 0091's.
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
        -- records written before the domain name a bucket's own address, which plays from the domain
        SELECT 'old/' || (regexp_match(audio_url,
            '^https://(?:audio[.]plyr[.]fm|pub-(?:d4ed8a1e39d44dac85263d86ad5676fd|841ec0f5a7854eaab01292d44aca4820|154b70b3121149eda0cf1ccbae78cb33|80e6615af1414078a77a2b477d915b15|0a0a2e70496c461581c9fafb442b269d)[.]r2[.]dev)/audio/([0-9a-zA-Z_-]{1,64}[.][0-9a-z]{2,5})(?:[?#]|$)'))[1]
    ) AS named WHERE key IS NOT NULL
$$;

-- Writes each again, so the triggers that keep track of files see it, and says
-- whose they are: every one of these is named by one account.
UPDATE plyr_index.track_records SET audio_url = audio_url
WHERE audio_url ~ '^https://pub-(?:841ec0f5a7854eaab01292d44aca4820|154b70b3121149eda0cf1ccbae78cb33|80e6615af1414078a77a2b477d915b15|0a0a2e70496c461581c9fafb442b269d)[.]r2[.]dev/audio/';
UPDATE plyr_catalog.track_files AS f SET proven = TRUE
FROM plyr_index.track_records AS t
WHERE t.record_uri = f.record_uri AND f.file_key LIKE 'old/%'
    AND t.audio_url ~ '^https://pub-(?:841ec0f5a7854eaab01292d44aca4820|154b70b3121149eda0cf1ccbae78cb33|80e6615af1414078a77a2b477d915b15|0a0a2e70496c461581c9fafb442b269d)[.]r2[.]dev/audio/';
