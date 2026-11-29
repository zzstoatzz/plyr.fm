-- Next takes over moderation.plyr.fm's labeler from prod. Consumers such as
-- Bluesky's appview remember how far through a labeler's stream they are by
-- seq, and prod's labels reached the hundreds, so a label next signs as that
-- DID must be numbered past anything prod ever served: a consumer coming back
-- with prod's cursor then gets every next label, never FutureCursor.
SELECT setval(
    'plyr_moderation.labels_seq_seq',
    GREATEST(100000, (SELECT coalesce(max(seq), 0) FROM plyr_moderation.labels))
);
