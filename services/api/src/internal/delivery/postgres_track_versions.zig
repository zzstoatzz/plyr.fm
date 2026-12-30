//! The audio a public track has had, for its artist: `plyr_catalog.track_versions`,
//! written by the trigger that reads each public record (migration 0095).
//!
//! plyr.fm keeps these as a convenience. They are in nobody's repository, only
//! the artist can list or play them (uploads/versions.zig), and putting one back
//! is an ordinary change of the track's record, made by the artist's own app.

const std = @import("std");
const pg = @import("pg");

/// How much replaced audio an artist can keep across all their tracks, counted
/// as they uploaded it. Past it the oldest go (`drop`).
pub const room_bytes: i64 = 10 * 1024 * 1024 * 1024;

pub const Version = struct {
    id: i64,
    current: bool,
    /// milliseconds; null until the audio worker has been asked
    since: ?i64,
    file: []const u8,
    /// what the record says to play it, when plyr.fm holds that file
    audio_url: ?[]const u8,
    blob_cid: ?[]const u8,
    media_type: ?[]const u8,
    file_type: ?[]const u8,
    duration_seconds: ?i64,
    size_bytes: ?i64,
};

pub const Listed = struct { versions: []const Version, used_bytes: i64 };

/// What the audio worker holds of a file: the audio as the artist sent it.
pub const Held = struct { size_bytes: i64, media_type: ?[]const u8, stored_at_ms: i64 };

pub const PostgresTrackVersions = struct {
    pool: *pg.Pool,

    /// The track's versions, newest first, or none when it isn't a public track
    /// of this artist's. Allocations belong to `allocator` (use an arena).
    pub fn list(self: PostgresTrackVersions, allocator: std.mem.Allocator, owner: []const u8, record_uri: []const u8) !Listed {
        const conn = try self.pool.acquire();
        defer self.pool.release(conn);
        var result = try conn.query(list_query, .{ record_uri, owner });
        defer result.deinit();
        var versions: std.ArrayList(Version) = .empty;
        while (try result.next()) |row| try versions.append(allocator, .{
            .id = try row.get(i64, 0),
            .current = try row.get(bool, 1),
            .since = try row.get(?i64, 2),
            .file = try allocator.dupe(u8, try row.get([]const u8, 3)),
            .audio_url = try copied(allocator, try row.get(?[]const u8, 4)),
            .blob_cid = try copied(allocator, try row.get(?[]const u8, 5)),
            .media_type = try copied(allocator, try row.get(?[]const u8, 6)),
            .file_type = try copied(allocator, try row.get(?[]const u8, 7)),
            .duration_seconds = try row.get(?i64, 8),
            .size_bytes = try row.get(?i64, 9),
        });
        var used = (try conn.row(used_query, .{owner})) orelse return error.CorruptProjection;
        defer used.deinit() catch {};
        return .{ .versions = try versions.toOwnedSlice(allocator), .used_bytes = try used.get(i64, 0) };
    }

    /// Takes versions past `room` off their artists' lists, those replaced longest
    /// ago first. An artist's newest one stays whatever its size, and so do the
    /// first plyr.fm's files. Returns how many went; their files follow a day
    /// later (postgres_served_files_store.zig).
    pub fn drop(self: PostgresTrackVersions, room: i64) !i64 {
        return try self.pool.exec(drop_query, .{room}) orelse 0;
    }

    /// Files whose size nobody asked about yet, or that weren't there an hour ago.
    pub fn unasked(self: PostgresTrackVersions, allocator: std.mem.Allocator, limit: u32) ![]const []const u8 {
        const conn = try self.pool.acquire();
        defer self.pool.release(conn);
        var result = try conn.query(unasked_query, .{@as(i64, limit)});
        defer result.deinit();
        var files: std.ArrayList([]const u8) = .empty;
        while (try result.next()) |row| try files.append(allocator, try allocator.dupe(u8, try row.get([]const u8, 0)));
        return files.toOwnedSlice(allocator);
    }

    /// Keeps the worker's answer; null when it holds no such file.
    pub fn learned(self: PostgresTrackVersions, file: []const u8, held: ?Held) !void {
        _ = try self.pool.exec(learned_query, .{
            file,
            if (held) |it| it.size_bytes else null,
            if (held) |it| it.media_type else null,
            if (held) |it| it.stored_at_ms else null,
        });
    }
};

fn copied(allocator: std.mem.Allocator, value: ?[]const u8) !?[]const u8 {
    return if (value) |text| try allocator.dupe(u8, text) else null;
}

/// A version (alias `v`) whose track is public and whose file is still there and
/// known to be this account's: a list gives out addresses that play what it names.
const there =
    \\JOIN plyr_index.track_records AS t ON t.record_uri = v.record_uri
    \\  AND NOT t.deleted AND t.audio_space IS NULL AND t.support_gate_type IS NULL
    \\JOIN plyr_catalog.track_files AS own ON own.record_uri = v.record_uri AND own.file_key = v.file_key AND own.proven
    \\WHERE (v.replaced_at IS NULL OR (v.dropped_at > v.replaced_at) IS NOT TRUE AND (v.size_bytes IS NOT NULL OR v.asked_at IS NULL)
    \\  AND NOT EXISTS (SELECT 1 FROM plyr_catalog.closed_files AS c WHERE c.file_key = v.file_key AND c.deleted_at IS NOT NULL))
;

const list_query =
    \\SELECT v.id, v.replaced_at IS NULL, (extract(epoch FROM COALESCE(v.since, v.stored_at)) * 1000)::bigint,
    \\  v.file_key, v.audio_url, v.blob_cid, v.media_type, v.file_type, v.duration_seconds, v.size_bytes
    \\FROM plyr_catalog.track_versions AS v
++ "\n" ++ there ++ "\n" ++
    \\  AND v.record_uri = $1 AND v.owner_did = $2
    \\ORDER BY COALESCE(v.since, v.stored_at) DESC NULLS LAST, v.replaced_at DESC NULLS FIRST, v.id DESC
    \\LIMIT 200
;

const used_query =
    \\SELECT COALESCE(sum(size_bytes), 0)::bigint FROM (
    \\  SELECT DISTINCT v.file_key, v.size_bytes FROM plyr_catalog.track_versions AS v
++ "\n" ++ there ++ "\n" ++
    \\  AND v.owner_did = $1 AND v.replaced_at IS NOT NULL) AS kept
;

const drop_query =
    \\WITH kept AS (
    \\  SELECT v.owner_did, v.file_key, array_agg(v.id) AS ids, max(v.size_bytes) AS size,
    \\    max(v.replaced_at) AS replaced_at, max(COALESCE(v.since, v.stored_at)) AS since
    \\  FROM plyr_catalog.track_versions AS v
++ "\n" ++ there ++ "\n" ++
    \\  AND v.replaced_at IS NOT NULL GROUP BY v.owner_did, v.file_key
    \\), filled AS (
    \\  SELECT ids, file_key, sum(size) OVER newest AS used, row_number() OVER newest AS place FROM kept
    \\  WINDOW newest AS (PARTITION BY owner_did ORDER BY replaced_at DESC, since DESC NULLS LAST, file_key ROWS UNBOUNDED PRECEDING))
    \\UPDATE plyr_catalog.track_versions AS v SET dropped_at = clock_timestamp() FROM filled AS f
    \\WHERE v.id = ANY (f.ids) AND f.used > $1 AND f.place > 1 AND f.file_key NOT LIKE 'old/%' AND v.replaced_at IS NOT NULL
;

const unasked_query =
    \\SELECT file_key FROM plyr_catalog.track_versions
    \\WHERE size_bytes IS NULL AND (asked_at IS NULL OR asked_at < now() - interval '1 hour')
    \\GROUP BY file_key ORDER BY min(asked_at) NULLS FIRST, file_key LIMIT $1
;

const learned_query =
    \\UPDATE plyr_catalog.track_versions SET asked_at = now(), size_bytes = COALESCE($2::bigint, size_bytes),
    \\  media_type = COALESCE(media_type, $3::text), stored_at = COALESCE(stored_at, to_timestamp($4::bigint / 1000.0))
    \\WHERE file_key = $1 AND size_bytes IS NULL
;

const cid_a = "b" ++ @as([58]u8, @splat('a'));
const cid_b = "b" ++ @as([58]u8, @splat('c'));
const upload = "media/" ++ @as([64]u8, @splat('0')) ++ "/01234567-89ab-cdef-0123-456789abcdef";

const Fixture = struct {
    pool: *pg.Pool,
    versions: PostgresTrackVersions,
    arena: std.mem.Allocator,

    /// What the record says; `space` when only some people may play it.
    fn write(self: Fixture, url: ?[]const u8, blob: ?[]const u8, space: ?[]const u8) !void {
        _ = try self.pool.exec(
            \\INSERT INTO plyr_index.track_records (record_uri, record_cid, owner_did, collection, rkey, title, artist_name,
            \\  file_type, record_created_at, audio_url, audio_blob_cid, audio_blob_media_type, audio_blob_size, audio_space,
            \\  duration_seconds, deleted, commit_rev, indexed_at_us)
            \\VALUES ('at://did:a/c/1', 'cid', 'did:a', 'c', '1', 'title', 'artist', 'flac', 'now', $1, $2::text,
            \\  CASE WHEN $2::text IS NULL THEN NULL ELSE 'audio/flac' END, CASE WHEN $2::text IS NULL THEN NULL ELSE 7 END, $3, 60, FALSE, 'r', 1)
            \\ON CONFLICT (record_uri) DO UPDATE SET record_cid = 'cid', title = 'title', artist_name = 'artist', file_type = 'flac',
            \\  record_created_at = 'now', audio_url = EXCLUDED.audio_url, audio_blob_cid = EXCLUDED.audio_blob_cid,
            \\  audio_blob_media_type = EXCLUDED.audio_blob_media_type, audio_blob_size = EXCLUDED.audio_blob_size,
            \\  audio_space = EXCLUDED.audio_space, duration_seconds = 60, deleted = FALSE
        , .{ url, blob, space });
    }

    fn list(self: Fixture) !Listed {
        return self.versions.list(self.arena, "did:a", "at://did:a/c/1");
    }

    /// The files listed, the playing one in brackets.
    fn expect(self: Fixture, wanted: []const []const u8) !void {
        const listed = try self.list();
        try std.testing.expectEqual(wanted.len, listed.versions.len);
        for (wanted, listed.versions, 0..) |file, version, index| {
            try std.testing.expectEqualStrings(file, version.file);
            try std.testing.expectEqual(index == 0, version.current);
        }
    }
};

test "each audio a public track had is listed once, for its artist" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const postgres_test_lock = @import("../testing/postgres_lock.zig");
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    var pool = try pg.Pool.initUri(io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 2 });
    defer pool.deinit();
    var name = (try pool.row("SELECT current_database()", .{})).?;
    const safe = std.mem.eql(u8, try name.get([]const u8, 0), "zig_test");
    try name.deinit();
    if (!safe) return error.UnsafeTestDatabase;
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    try @import("postgres_mirror_store.zig").createTestTables(pool);
    _ = try pool.exec("DROP TABLE plyr_catalog.track_files, plyr_catalog.closed_files", .{});
    try @import("../projection/postgres_track_store.zig").createTestTable(pool);
    try @import("../account/postgres_availability_store.zig").createTestTable(pool);
    _ = try pool.exec("CREATE TABLE plyr_catalog.legacy_audio_copies (legacy_url text PRIMARY KEY, origin_url text NOT NULL)", .{});
    _ = try pool.exec(@embedFile("migration_0090_track_files"), .{});
    _ = try pool.exec(@embedFile("migration_0091_old_site_files"), .{});
    _ = try pool.exec("ALTER TABLE plyr_catalog.closed_files ADD COLUMN deleted_at timestamptz", .{}); // 0093

    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    const f: Fixture = .{ .pool = pool, .versions = .{ .pool = pool }, .arena = arena.allocator() };

    // replaced before the table was there: the file is known, not what the record said
    const old = "https://audio.plyr.fm/audio/0123456789abcdef.mp3";
    try f.write(old, null, null);
    try f.write(null, cid_a, null);
    _ = try pool.exec(@embedFile("migration_0095_track_versions"), .{});
    // 0092's, which this has no use for
    _ = try pool.exec("CREATE TABLE plyr_catalog.cover_files (record_uri text, file_key text, owner_did text)", .{});
    _ = try pool.exec("CREATE FUNCTION plyr_catalog.cover_key(url text) RETURNS text LANGUAGE sql AS 'SELECT url'", .{});
    _ = try pool.exec(@embedFile("migration_0096_own_files"), .{});
    _ = try pool.exec(@embedFile("migration_0097_version_room"), .{});
    _ = try pool.exec("ALTER TABLE plyr_catalog.track_files ALTER COLUMN proven SET DEFAULT TRUE", .{}); // all theirs until the end
    try std.testing.expectEqual(@as(usize, 2), (try f.versions.unasked(f.arena, 20)).len);
    try f.versions.learned("old/0123456789abcdef.mp3", .{ .size_bytes = 100, .media_type = "audio/mpeg", .stored_at_ms = 1000 });
    try f.versions.learned("audio/" ++ cid_a, .{ .size_bytes = 7, .media_type = "audio/other", .stored_at_ms = 2000 });
    try std.testing.expectEqual(@as(usize, 0), (try f.versions.unasked(f.arena, 20)).len);
    try f.expect(&.{ "audio/" ++ cid_a, "old/0123456789abcdef.mp3" });
    const before = try f.list();
    try std.testing.expectEqual(@as(i64, 100), before.used_bytes); // what it plays now doesn't count
    try std.testing.expectEqualStrings("audio/flac", before.versions[0].media_type.?);
    try std.testing.expectEqualStrings("audio/mpeg", before.versions[1].media_type.?);
    try std.testing.expectEqualStrings(old, before.versions[1].audio_url.?);
    try std.testing.expectEqual(@as(?i64, 1000), before.versions[1].since);

    // nobody else's, whatever they ask for
    try std.testing.expectEqual(@as(usize, 0), (try f.versions.list(f.arena, "did:b", "at://did:a/c/1")).versions.len);

    // new audio, then the same audio with its original copied to the artist's server
    try f.write("https://media.plyr.fm/" ++ upload, null, null);
    try f.write("https://media.plyr.fm/" ++ upload, cid_b, null);
    try f.expect(&.{ upload, "audio/" ++ cid_a, "old/0123456789abcdef.mp3" });
    // the index is built again, and reads the same record
    _ = try pool.exec("DELETE FROM plyr_index.track_records", .{});
    try f.write("https://media.plyr.fm/" ++ upload, cid_b, null);
    try f.expect(&.{ upload, "audio/" ++ cid_a, "old/0123456789abcdef.mp3" });
    try f.versions.learned(upload, .{ .size_bytes = 1000, .media_type = "audio/flac", .stored_at_ms = 3000 });

    // put back: it is the one playing, and there is no second row for it
    try f.write(null, cid_a, null);
    const restored = try f.list();
    try std.testing.expectEqual(@as(usize, 3), restored.versions.len);
    for (restored.versions) |version| try std.testing.expectEqual(std.mem.eql(u8, version.file, "audio/" ++ cid_a), version.current);
    try std.testing.expectEqual(@as(i64, 1100), restored.used_bytes);

    // private: nothing to list, and nothing counted. public again from a new file is not a new version
    try f.write(null, null, "at://space");
    try std.testing.expectEqual(@as(usize, 0), (try f.list()).versions.len);
    try std.testing.expectEqual(@as(i64, 0), (try f.list()).used_bytes);
    const again = "b" ++ @as([58]u8, @splat('d'));
    try f.write(null, again, null);
    try f.expect(&.{ "audio/" ++ again, upload, "old/0123456789abcdef.mp3" });

    // a file that is gone isn't offered, nor one the worker never had
    _ = try pool.exec("INSERT INTO plyr_catalog.closed_files (file_key, deleted_at) VALUES ($1, now())", .{@as([]const u8, upload)});
    try f.expect(&.{ "audio/" ++ again, "old/0123456789abcdef.mp3" });
    try f.write(null, cid_b, null);
    try f.versions.learned("audio/" ++ again, null);
    try f.expect(&.{ "audio/" ++ cid_b, "old/0123456789abcdef.mp3" });

    // audio from somewhere else replaces it too, and there is nothing to keep of that
    try f.write("https://elsewhere.example/x.mp3", null, null);
    const elsewhere = try f.list();
    for (elsewhere.versions) |version| try std.testing.expect(!version.current);

    // someone else's upload, named in their own record: not listed, and it isn't counted
    _ = try pool.exec("ALTER TABLE plyr_catalog.track_files ALTER COLUMN proven SET DEFAULT FALSE", .{});
    const used = elsewhere.used_bytes;
    const foreign = "media/" ++ @as([64]u8, @splat('2')) ++ "/01234567-89ab-cdef-0123-456789abcdef";
    try f.write("https://media.plyr.fm/" ++ foreign, null, null);
    try f.versions.learned(foreign, .{ .size_bytes = 5, .media_type = "audio/flac", .stored_at_ms = 4000 });
    for ((try f.list()).versions) |version| try std.testing.expect(!std.mem.eql(u8, version.file, foreign));
    try f.write("https://elsewhere.example/x.mp3", null, null);
    try std.testing.expectEqual(elsewhere.versions.len, (try f.list()).versions.len);
    try std.testing.expectEqual(used, (try f.list()).used_bytes);
    _ = try pool.exec("UPDATE plyr_catalog.track_files SET proven = TRUE WHERE file_key = $1", .{@as([]const u8, foreign)});
    try std.testing.expectEqual(used + 5, (try f.list()).used_bytes);

    // past the room, the ones replaced longest ago go, and nobody's before that
    _ = try pool.exec("ALTER TABLE plyr_catalog.track_files ALTER COLUMN proven SET DEFAULT TRUE", .{});
    _ = try pool.exec("DELETE FROM plyr_catalog.track_versions", .{});
    const cids = [_][]const u8{ "b" ++ @as([58]u8, @splat('h')), "b" ++ @as([58]u8, @splat('i')), "b" ++ @as([58]u8, @splat('j')), "b" ++ @as([58]u8, @splat('k')) };
    for (cids) |cid| {
        try f.write(null, cid, null);
        try f.versions.learned(try f.arena.print("audio/{s}", .{cid}), .{ .size_bytes = 10, .media_type = "audio/flac", .stored_at_ms = 5000 });
    }
    try std.testing.expectEqual(@as(i64, 30), (try f.list()).used_bytes);
    try std.testing.expectEqual(@as(i64, 0), try f.versions.drop(30));
    try std.testing.expectEqual(@as(i64, 1), try f.versions.drop(29));
    try f.expect(&.{ "audio/" ++ cids[3], "audio/" ++ cids[2], "audio/" ++ cids[1] });
    try std.testing.expectEqual(@as(i64, 20), (try f.list()).used_bytes);
    try std.testing.expectEqual(@as(i64, 0), try f.versions.drop(29));
    // the one just replaced stays, even alone too big for it; the first plyr.fm's are never deleted, so they stay too
    _ = try pool.exec("UPDATE plyr_catalog.track_versions SET file_key = 'old/0123456789abcdef.mp3' WHERE file_key = 'audio/' || $1", .{cids[1]});
    _ = try pool.exec("INSERT INTO plyr_catalog.track_files (record_uri, file_key, owner_did, current) VALUES ('at://did:a/c/1', 'old/0123456789abcdef.mp3', 'did:a', FALSE) ON CONFLICT DO NOTHING", .{});
    try std.testing.expectEqual(@as(i64, 0), try f.versions.drop(1));
    try f.expect(&.{ "audio/" ++ cids[3], "audio/" ++ cids[2], "old/0123456789abcdef.mp3" });
    // put back from a list read before it went, and replaced again: a version like any other
    try f.write(null, cids[0], null);
    try std.testing.expectEqual(@as(usize, 4), (try f.list()).versions.len);
    try f.write(null, cids[3], null);
    try std.testing.expectEqual(@as(usize, 4), (try f.list()).versions.len);
    try std.testing.expectEqual(@as(i64, 1), try f.versions.drop(1)); // now cids[2] is the oldest that can go
    for ((try f.list()).versions) |version| try std.testing.expect(!std.mem.eql(u8, version.file, "audio/" ++ cids[2]));
}
