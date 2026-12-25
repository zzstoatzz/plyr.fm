//! Audio nobody can play: a file that is damaged or gone.
//!
//! The waveform prober tries every public track's current audio and keeps why
//! it failed (`plyr_index.track_waveforms`). Two failures say the file itself
//! is broken: ffmpeg read all of it and couldn't decode it, or its host says
//! it isn't there (404 or 410). Each has to come back the same three times in
//! a row, over half an hour. A host that is down or slow never counts.
//!
//! The verdict belongs to the audio, not the record, so replacing the file
//! lifts it at once, and a file that comes back lifts it on the next try.
//!
//! plyr.fm doesn't pick a broken track for anyone (feeds, charts, tags,
//! suggestions, radio). Its page, its artist's page and its record stay.

const pg = @import("pg");
const audioKey = @import("postgres_duration_store.zig").audioKey;

/// The verdict on what the track aliased `t` plays, from the prober's row
/// aliased `w`: 'damaged', 'gone' or NULL.
pub fn verdict(comptime t: []const u8, comptime w: []const u8) []const u8 {
    return "CASE WHEN " ++ w ++ ".attempts >= 3 AND " ++ w ++ ".audio_key = " ++ audioKey(t) ++
        " THEN CASE " ++ w ++ ".last_error WHEN 'DecodeFailed' THEN 'damaged' WHEN 'AudioGone' THEN 'gone' END END";
}

/// A discovery filter on the track aliased `v`.
pub const playable = "  AND NOT EXISTS (SELECT 1 FROM plyr_index.track_waveforms AS probed" ++
    " WHERE probed.record_uri = v.record_uri AND " ++ verdict("v", "probed") ++ " IS NOT NULL)\n";

/// The prober's table, empty, for tests whose queries read it.
pub fn createTestTable(pool: *pg.Pool) !void {
    _ = try pool.exec(@embedFile("migration_0062_track_waveforms"), .{});
    _ = try pool.exec("ALTER TABLE plyr_index.track_waveforms ADD COLUMN IF NOT EXISTS audio_key TEXT", .{});
}
