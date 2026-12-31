SELECT (row->'metadata'->>'created_at')::timestamptz >= now() - interval '48 hours',
       EXISTS (SELECT 1 FROM plyr_moderation.herald_listed
               WHERE record_uri = row->'record'->>'uri')
FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS records(row, position)
ORDER BY position
