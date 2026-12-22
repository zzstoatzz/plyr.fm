//! PostgreSQL adapter for access.Restrictions: moderation's hold on audio in
//! a space.
//!
//! A track is taken down by the copyright label without an `allow`, the same
//! reading its page and playback use; `exclude` only keeps it off feeds. Its
//! own playback and downloads are refused either way. The space closes once
//! nothing in it is still up, so one takedown doesn't cost an album's buyers
//! the rest of it. Only the space authority's own tracks count, so a
//! stranger's record pointing into someone else's space can neither close nor
//! open it, and a deleted track still counts as taken down, so deleting the
//! public record does not undo a takedown.

const std = @import("std");
const pg = @import("pg");
const access = @import("access.zig");
const postgres_test_lock = @import("../testing/postgres_lock.zig");

pub const PostgresRestrictions = struct {
    pool: *pg.Pool,

    pub fn restrictions(self: *PostgresRestrictions) access.Restrictions {
        return .{ .context = self, .closed_fn = closedFn, .taken_down_fn = takenDownFn };
    }

    fn of(context: *anyopaque) *PostgresRestrictions {
        return @ptrCast(@alignCast(context));
    }

    fn closedFn(context: *anyopaque, _: std.mem.Allocator, authority: []const u8, space_uri: []const u8) anyerror!bool {
        var row = (try of(context).pool.row(closed_sql, .{ authority, space_uri })) orelse return error.Unavailable;
        defer row.deinit() catch {};
        return row.get(bool, 0);
    }

    fn takenDownFn(context: *anyopaque, _: std.mem.Allocator, record_uri: []const u8) anyerror!bool {
        var row = (try of(context).pool.row(taken_down_sql, .{record_uri})) orelse return error.Unavailable;
        defer row.deinit() catch {};
        return row.get(bool, 0);
    }
};

/// a track policy aliased `p` that takes its track down
const down =
    \\(p.moderation_decision IS DISTINCT FROM 'allow'
    \\  AND COALESCE(p.operator_labels, '[]'::jsonb) ?| ARRAY['copyright-violation'])
;

const closed_sql =
    \\SELECT COALESCE(bool_or(held.down), false)
    \\  AND NOT COALESCE(bool_or(NOT held.down AND NOT held.deleted), false)
    \\FROM (
    \\  SELECT t.deleted,
++ " " ++ down ++
    \\ AS down
    \\  FROM plyr_index.track_records t
    \\  LEFT JOIN plyr_index.track_policies p ON p.record_uri = t.record_uri
    \\  WHERE t.owner_did = $1
    \\    AND t.audio_space IS NOT NULL
    \\    AND left(t.audio_space, length($2) + 1) = $2 || '/'
    \\) held
;

const taken_down_sql = "SELECT EXISTS (SELECT 1 FROM plyr_index.track_policies p WHERE p.record_uri = $1 AND " ++ down ++ ")";

test "a takedown refuses its track, and closes a space once nothing in it is up" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    var pool = try pg.Pool.initUri(io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 1 });
    defer pool.deinit();
    try requireDisposableDatabase(pool);
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{}) catch null;
    // 0051 then 0052, as deployed: the track index stays, the removal list goes
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.track_records (record_uri text PRIMARY KEY, owner_did text NOT NULL, audio_space text, deleted boolean NOT NULL DEFAULT false)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.track_policies (record_uri text PRIMARY KEY, operator_labels jsonb NOT NULL DEFAULT '[]', moderation_decision text)", .{});
    _ = try pool.exec(@embedFile("migration_0051_space_removals"), .{});
    _ = try pool.exec(@embedFile("migration_0052_drop_space_removals"), .{});

    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var adapter: PostgresRestrictions = .{ .pool = pool };
    const port = adapter.restrictions();

    const artist = "did:plc:artist";
    const album = "at://did:plc:artist/space/fm.plyr.next.audio/3album";
    const single = "at://did:plc:artist/space/fm.plyr.next.audio/3single";
    // a space whose name extends the album's must not be caught by the prefix
    const album2 = "at://did:plc:artist/space/fm.plyr.next.audio/3album2";
    _ = try pool.exec(
        \\INSERT INTO plyr_index.track_records (record_uri, owner_did, audio_space) VALUES
        \\ ('at://did:plc:artist/fm.plyr.track/1', 'did:plc:artist', $1 || '/did:plc:artist/fm.plyr.track/1'),
        \\ ('at://did:plc:artist/fm.plyr.track/2', 'did:plc:artist', $2 || '/did:plc:artist/fm.plyr.track/2'),
        \\ ('at://did:plc:artist/fm.plyr.track/3', 'did:plc:artist', $3 || '/did:plc:artist/fm.plyr.track/3'),
        \\ ('at://did:plc:troll/fm.plyr.track/9', 'did:plc:troll', $2 || '/did:plc:troll/fm.plyr.track/9')
    , .{ album, single, album2 });
    try std.testing.expect(!try port.closed(a, artist, album));

    const first = "at://did:plc:artist/fm.plyr.track/1";
    const second = "at://did:plc:artist/fm.plyr.track/4";
    const label = "INSERT INTO plyr_index.track_policies (record_uri, operator_labels) VALUES ($1, '[\"copyright-violation\"]')";
    _ = try pool.exec("INSERT INTO plyr_index.track_records (record_uri, owner_did, audio_space) VALUES ($1, 'did:plc:artist', $2 || '/did:plc:artist/fm.plyr.track/4')", .{ second, album });

    // kept off feeds: it still plays, so nothing closes
    _ = try pool.exec("INSERT INTO plyr_index.track_policies (record_uri, moderation_decision) VALUES ('at://did:plc:artist/fm.plyr.track/3', 'exclude')", .{});
    try std.testing.expect(!try port.closed(a, artist, album2));
    try std.testing.expect(!try port.takenDown(a, "at://did:plc:artist/fm.plyr.track/3"));

    // one track down: refused itself, while the rest of the album stays open
    _ = try pool.exec(label, .{first});
    try std.testing.expect(try port.takenDown(a, first));
    try std.testing.expect(!try port.takenDown(a, second));
    try std.testing.expect(!try port.closed(a, artist, album));

    // nothing left up closes the space, and only that space
    _ = try pool.exec(label, .{second});
    try std.testing.expect(try port.closed(a, artist, album));
    try std.testing.expect(!try port.closed(a, artist, album2));
    try std.testing.expect(!try port.closed(a, artist, single));
    // deleting the public records does not reopen it
    _ = try pool.exec("UPDATE plyr_index.track_records SET deleted = true WHERE record_uri = $1", .{first});
    try std.testing.expect(try port.closed(a, artist, album));
    // a moderator's allow does
    _ = try pool.exec("UPDATE plyr_index.track_policies SET moderation_decision = 'allow' WHERE record_uri = $1", .{second});
    try std.testing.expect(!try port.takenDown(a, second));
    try std.testing.expect(!try port.closed(a, artist, album));

    // someone else's track pointing into the artist's space cannot close it
    _ = try pool.exec(label, .{"at://did:plc:troll/fm.plyr.track/9"});
    try std.testing.expect(!try port.closed(a, artist, single));
}

fn requireDisposableDatabase(pool: *pg.Pool) !void {
    var row = try pool.row("SELECT current_database()", .{}) orelse return error.MissingDatabase;
    defer row.deinit() catch {};
    if (!std.mem.eql(u8, try row.get([]const u8, 0), "zig_test")) return error.UnsafeTestDatabase;
}
