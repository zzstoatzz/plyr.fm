-- Production kept the audio of public tracks with downloads off (or for
-- supporters) in its private bucket, so their records name
-- `https://api.plyr.fm/audio/{file_id}` and carry no blob. Next must not read
-- prod, so scripts/copy_legacy_private_audio copies each one's playback file
-- into next's audio origin (content-addressed) and records it here. Playback
-- and the api.plyr.fm `/audio/` route prefer this copy for ungated records.
-- Durations and waveforms are not read from it.
--
-- Not derived from records: a replay doesn't rebuild it. Keep it with the
-- database backup, like legacy_track_links (docs/legacy-track-links.md).
CREATE TABLE plyr_index.legacy_audio_copies (
    legacy_url TEXT PRIMARY KEY CHECK (legacy_url ~ '^https://api[.]plyr[.]fm/audio/[A-Za-z0-9]{1,64}$'),
    origin_url TEXT NOT NULL CHECK (origin_url ~ '^https://[^/@]+/audio/b[a-z2-7]{58}$'),
    artifact_cid TEXT NOT NULL CHECK (artifact_cid ~ '^b[a-z2-7]{58}$'),
    copied_at_us BIGINT NOT NULL CHECK (copied_at_us >= 0)
);
