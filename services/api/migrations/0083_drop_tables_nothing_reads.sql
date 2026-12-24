-- What the retired python backend and next's first server-side sign-in left
-- behind. No code, function, view or foreign key outside this list names them.
-- The last copy is the backup of 2026-12-24, restored twice before this ran and
-- kept for a year (services/backup). No CASCADE: a dependency nobody knew about
-- stops the deploy instead of going with them. The public schema stays, since
-- the vector and pg_trgm extensions live in it.
DROP TABLE IF EXISTS
    public.albums, public.alembic_version, public.artists, public.collection_events,
    public.copyright_scans, public.exchange_tokens, public.feature_flags,
    public.jam_participants, public.jams, public.jobs, public.oauth_states,
    public.pending_add_accounts, public.pending_dev_tokens, public.pending_scope_upgrades,
    public.playlists, public.queue_state, public.sensitive_images, public.share_link_events,
    public.share_links, public.tags, public.track_comments, public.track_likes,
    public.track_plays, public.track_revisions, public.track_tags, public.tracks,
    public.upload_feedback, public.user_copyright_configs, public.user_preferences,
    public.user_sessions;

DROP TABLE plyr_auth.exchange_tokens, plyr_auth.oauth_requests, plyr_auth.sessions,
    plyr_command.record_keys;
DROP SCHEMA plyr_auth;
DROP SCHEMA plyr_command;

-- the space sync's copy (removed with it)
DROP TABLE plyr_index.space_records, plyr_index.space_cursors;
