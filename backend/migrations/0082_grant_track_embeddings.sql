-- Playlist suggestions (getPlaylistSuggestions) compare the atlas's vectors.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT ON plyr_index.track_embeddings TO plyr_zig_canary;
    END IF;
END
$$;
