-- Anyone can write a record that names someone else's file. Until now that
-- counted like the owner's: it kept a file served after its artist made the
-- track private, and could open it again. Now a name counts when the file is
-- known to be the account's own (`proven`): it named the file first, uploaded
-- it to plyr.fm, or has it on its own server, which delivery/served_files.zig
-- asks. An account that hasn't shown it changes nothing about the file.
ALTER TABLE plyr_catalog.track_files
    -- what was there before this counts, as it did: bands share files between accounts
    ADD COLUMN proven BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN named_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- when its server was last asked in vain
    ADD COLUMN asked_at TIMESTAMPTZ;
ALTER TABLE plyr_catalog.track_files ALTER COLUMN proven SET DEFAULT FALSE;
CREATE INDEX ix_track_files_unproven ON plyr_catalog.track_files (named_at) WHERE NOT proven;

ALTER TABLE plyr_catalog.cover_files
    ADD COLUMN proven BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN named_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN asked_at TIMESTAMPTZ;
ALTER TABLE plyr_catalog.cover_files ALTER COLUMN proven SET DEFAULT FALSE;
CREATE INDEX ix_cover_files_unproven ON plyr_catalog.cover_files (named_at) WHERE NOT proven;

-- Whether a file is the account's, as far as plyr.fm knows without asking.
CREATE FUNCTION plyr_catalog.is_own_file(key TEXT, did TEXT) RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT EXISTS (SELECT 1 FROM plyr_catalog.track_files WHERE file_key = key AND owner_did = did AND proven)
        OR EXISTS (SELECT 1 FROM plyr_catalog.cover_files WHERE file_key = key AND owner_did = did AND proven)
        OR CASE
            -- an upload carries its owner's name
            WHEN key LIKE 'media/%' THEN split_part(key, '/', 2) = encode(sha256(convert_to(did, 'UTF8')), 'hex')
            -- the first plyr.fm's: everyone with a public one is in the tables above,
            -- and the rest were private or deleted
            WHEN key LIKE 'old/%' OR key LIKE 'old-images/%' THEN FALSE
            ELSE NOT EXISTS (SELECT 1 FROM plyr_catalog.track_files WHERE file_key = key AND owner_did <> did)
                AND NOT EXISTS (SELECT 1 FROM plyr_catalog.cover_files WHERE file_key = key AND owner_did <> did)
        END
$$;

-- Before the row is written, so both triggers that name files stay as they are.
CREATE FUNCTION plyr_catalog.stamp_own_file() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    NEW.proven := NEW.proven OR plyr_catalog.is_own_file(NEW.file_key, NEW.owner_did);
    RETURN NEW;
END
$$;
CREATE TRIGGER own_file BEFORE INSERT ON plyr_catalog.track_files
FOR EACH ROW EXECUTE FUNCTION plyr_catalog.stamp_own_file();
CREATE TRIGGER own_file BEFORE INSERT ON plyr_catalog.cover_files
FOR EACH ROW EXECUTE FUNCTION plyr_catalog.stamp_own_file();

-- The atlas draws every cover from one picture, made once a day. A cover in it
-- that isn't served anymore can't be taken out, so the whole picture goes and
-- the covers load one by one until the next.
CREATE FUNCTION plyr_catalog.sheet_outdated(sheet JSONB) RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(sheet -> 'urls') AS cover(url)
        JOIN plyr_catalog.closed_files AS c ON c.file_key = plyr_catalog.cover_key(cover.url))
$$;
