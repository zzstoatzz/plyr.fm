-- A track holds its cover as an image on its PDS, and usually a link to it too.
-- Only the link was read, so a track moved to only you and back (which drops
-- the link) showed no cover. New records now fall back to the image; these are
-- the ones already here.
-- Way back: none needed, each address is made from the record itself.
UPDATE plyr_index.track_records
SET image_url = 'https://media.plyr.fm/images/' || (record_json #>> '{imageBlob,ref,$link}') || '?did=' || owner_did
WHERE NOT deleted AND image_url IS NULL
  AND record_json #>> '{imageBlob,$type}' = 'blob'
  AND record_json #>> '{imageBlob,ref,$link}' ~ '^bafkrei[a-z2-7]{52}$'
  AND record_json #>> '{imageBlob,mimeType}' IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')
  AND record_json #>> '{imageBlob,size}' ~ '^([1-9][0-9]{0,6}|10000000)$';
