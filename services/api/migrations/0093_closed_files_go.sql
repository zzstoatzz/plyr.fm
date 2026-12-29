-- A file plyr.fm stopped serving is deleted 30 days after every track that named
-- it is gone for good (internal/delivery/served_files.zig).
ALTER TABLE plyr_catalog.closed_files
    -- since when; empty while any of them may only be away, like a paused account's
    ADD COLUMN unneeded_since TIMESTAMPTZ,
    -- when the worker was asked to delete it. failed_at_us is 0 once it has
    ADD COLUMN deleted_at TIMESTAMPTZ;
