-- The empty public tables migrations 0010-0023 grant on and import from. They
-- belonged to the retired python backend; production still has them, a fresh
-- database does not. Load this before scripts/migrate on a new database.
CREATE TABLE public.artists (
    did VARCHAR PRIMARY KEY,
    handle VARCHAR NOT NULL,
    display_name VARCHAR NOT NULL,
    avatar_url VARCHAR,
    pds_url VARCHAR
);

CREATE TABLE public.albums (id VARCHAR PRIMARY KEY);

CREATE TABLE public.tracks (
    id SERIAL PRIMARY KEY,
    atproto_record_uri VARCHAR,
    visibility VARCHAR NOT NULL DEFAULT 'public',
    space_uri VARCHAR,
    operator_labels JSONB NOT NULL DEFAULT '[]',
    moderation_override VARCHAR,
    play_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE public.user_preferences (did VARCHAR PRIMARY KEY);

CREATE TABLE public.share_links (id SERIAL PRIMARY KEY);

CREATE TABLE public.share_link_events (id SERIAL PRIMARY KEY);
