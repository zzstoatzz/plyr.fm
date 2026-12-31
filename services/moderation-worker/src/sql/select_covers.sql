WITH covers AS (
    SELECT record_uri, record_cid, owner_did, coalesce(title, '') AS title, image_url, NULL::text AS blob_cid,
           indexed_at_us
    FROM plyr_index.track_records
    WHERE NOT deleted AND collection = $1 AND image_url IS NOT NULL
    UNION ALL
    SELECT record_uri, record_cid, owner_did, coalesce(name, ''), NULL, cover_blob_cid, indexed_at_us
    FROM plyr_index.list_records
    WHERE NOT deleted AND collection = $2 AND cover_blob_cid IS NOT NULL
)
SELECT c.record_uri, c.record_cid, c.owner_did, c.title, c.image_url, c.blob_cid, c.indexed_at_us,
       coalesce(a.handle, ''), coalesce(a.display_name, '')
FROM covers c
LEFT JOIN plyr_index.actor_identities a ON a.did = c.owner_did
WHERE (c.indexed_at_us, c.record_uri) > ($3, $4) AND c.indexed_at_us <= $5
ORDER BY c.indexed_at_us, c.record_uri
LIMIT $6
