-- How many plays that counted came from each app, by day, for the chart at the
-- bottom of the stats page. Totals only: no row says which play, track or
-- person a number came from.
CREATE TABLE plyr_playback.app_plays (
    day DATE NOT NULL,
    app TEXT NOT NULL CHECK (app IN ('iphone', 'web-phone', 'web-computer', 'other')),
    plays BIGINT NOT NULL CHECK (plays >= 0),
    PRIMARY KEY (day, app)
);

DO $grants$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'plyr_zig_canary') THEN
        GRANT SELECT, INSERT, UPDATE ON plyr_playback.app_plays TO plyr_zig_canary;
    END IF;
END
$grants$;

-- The API has named the app on its request logs since 2026-12-27 19:41 UTC.
-- These are the plays it logged from then until this was written.
INSERT INTO plyr_playback.app_plays (day, app, plays) VALUES
    ('2026-12-27', 'web-phone', 4),
    ('2026-12-27', 'web-computer', 3),
    ('2026-12-28', 'web-computer', 36),
    ('2026-12-28', 'web-phone', 26),
    ('2026-12-28', 'iphone', 22),
    ('2026-12-29', 'web-phone', 2);
