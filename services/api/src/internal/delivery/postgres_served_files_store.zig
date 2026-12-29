//! Decides which stored files are served and keeps `plyr_catalog.closed_files`;
//! the rules are in served_files.zig.

const std = @import("std");
const pg = @import("pg");

/// Whoever holds the files. An error means the answer isn't known.
pub const Audio = struct {
    context: *anyopaque,
    set_served_fn: *const fn (*anyopaque, file: []const u8, served: bool, turn: i64) anyerror!void,

    pub fn setServed(self: Audio, file: []const u8, served: bool, turn: i64) anyerror!void {
        return self.set_served_fn(self.context, file, served, turn);
    }
};

pub const Settled = enum { opened, closed, failed, unchanged };

pub const Error = error{ StoreUnavailable, CorruptProjection, OutOfMemory };

/// How long a file waits after the worker didn't answer.
const retry_us: i64 = 15 * std.time.us_per_s;

pub const PostgresServedFilesStore = struct {
    pool: *pg.Pool,

    /// Files whose tracks and state disagree, those waiting to be served first.
    /// Allocations belong to `allocator` (use an arena per batch).
    pub fn due(self: PostgresServedFilesStore, allocator: std.mem.Allocator, now_us: i64, limit: u32) Error![]const []const u8 {
        const conn = self.pool.acquire() catch return error.StoreUnavailable;
        defer self.pool.release(conn);
        _ = conn.exec(returned_query, .{}) catch |err| return failed(conn, "returned accounts' files", err);
        var result = conn.query(due_query, .{ now_us - retry_us, @as(i64, limit) }) catch |err|
            return failed(conn, "files due", err);
        defer result.deinit();
        var files: std.ArrayList([]const u8) = .empty;
        while (result.next() catch return error.StoreUnavailable) |row| {
            const file = row.get([]const u8, 0) catch return error.CorruptProjection;
            try files.append(allocator, try allocator.dupe(u8, file));
        }
        return files.toOwnedSlice(allocator);
    }

    /// Looks at one file again and does what its tracks ask for now. The lock
    /// lasts through the worker's answer; if this server dies, it goes with the
    /// connection, and the turn guards against an ask still on its way.
    pub fn settle(self: PostgresServedFilesStore, file: []const u8, now_us: i64, audio: Audio) Error!Settled {
        const conn = self.pool.acquire() catch return error.StoreUnavailable;
        defer self.pool.release(conn);
        if (!try flag(conn, "SELECT pg_try_advisory_lock(hashtextextended('served-file:' || $1, 0))", file)) return .unchanged;
        defer _ = flag(conn, "SELECT pg_advisory_unlock(hashtextextended('served-file:' || $1, 0))", file) catch {};

        const serve = (try self.wanted(conn, file)) orelse return .unchanged;
        const turn = blk: {
            var row = (conn.row(begin_query, .{file}) catch |err| return failed(conn, "file turn", err)) orelse
                return error.CorruptProjection;
            defer row.deinit() catch {};
            break :blk row.get(i64, 0) catch return error.CorruptProjection;
        };
        audio.setServed(file, serve, turn) catch {
            _ = conn.exec("UPDATE plyr_catalog.closed_files SET failed_at_us = $2 WHERE file_key = $1", .{ file, now_us }) catch |err|
                return failed(conn, "file retry", err);
            return .failed;
        };
        _ = conn.exec(if (serve)
            "DELETE FROM plyr_catalog.closed_files WHERE file_key = $1"
        else
            "UPDATE plyr_catalog.closed_files SET applied = TRUE, failed_at_us = 0 WHERE file_key = $1", .{file}) catch |err|
            return failed(conn, "file state", err);
        return if (serve) .opened else .closed;
    }

    /// Whether to serve the file, or null when it is as its tracks ask.
    fn wanted(_: PostgresServedFilesStore, conn: *pg.Conn, file: []const u8) Error!?bool {
        var row = (conn.row(wanted_query, .{file}) catch |err| return failed(conn, "file use", err)) orelse return null;
        defer row.deinit() catch {};
        return row.get(bool, 0) catch return error.CorruptProjection;
    }
};

fn flag(conn: *pg.Conn, query: []const u8, file: []const u8) Error!bool {
    var row = (conn.row(query, .{file}) catch |err| return failed(conn, "file lock", err)) orelse return error.CorruptProjection;
    defer row.deinit() catch {};
    return row.get(bool, 0) catch error.CorruptProjection;
}

fn failed(conn: *pg.Conn, what: []const u8, err: anyerror) Error {
    if (conn.err) |pg_err|
        std.log.err("{s}: {}: {s}", .{ what, err, pg_err.message })
    else
        std.log.err("{s}: {}", .{ what, err });
    return error.StoreUnavailable;
}

// An account that was gone when the table was made is back, so its files are
// handled like everyone's from here on.
const returned_query =
    \\UPDATE plyr_catalog.track_files AS f SET left_behind = FALSE
    \\FROM plyr_index.account_availability AS a
    \\WHERE f.left_behind AND a.repo_did = f.owner_did AND a.available
;

/// `used`: a public track plays this file. `unused`: every track that named it
/// in public is known not to be public now. Neither is a guess: a track record
/// missing from the index makes both false, and nothing changes.
fn usage(comptime filter: []const u8) []const u8 {
    return
    \\SELECT f.file_key,
    \\  COALESCE(bool_or(f.current AND a.available AND NOT v.deleted
    \\    AND v.audio_space IS NULL AND v.support_gate_type IS NULL), FALSE) AS used,
    \\  bool_and(COALESCE(v.deleted OR v.audio_space IS NOT NULL OR v.support_gate_type IS NOT NULL, FALSE)
    \\    OR COALESCE(NOT a.available, FALSE))
    \\    AND bool_or(NOT f.left_behind) AS unused
    \\FROM plyr_catalog.track_files AS f
    \\LEFT JOIN plyr_index.track_records AS v ON v.record_uri = f.record_uri
    \\LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = f.owner_did
    ++ "\n" ++ filter ++ "\nGROUP BY f.file_key\nUNION ALL\n" ++
        // a cover shows while any record that names it exists, whoever may listen
        \\SELECT f.file_key,
        \\  COALESCE(bool_or(f.current AND a.available AND NOT COALESCE(v.deleted, l.deleted)), FALSE) AS used,
        \\  bool_and(COALESCE(v.deleted, l.deleted, FALSE) OR COALESCE(NOT a.available, FALSE))
        \\    AND bool_or(NOT f.left_behind) AS unused
        \\FROM plyr_catalog.cover_files AS f
        \\LEFT JOIN plyr_index.track_records AS v ON v.record_uri = f.record_uri
        \\LEFT JOIN plyr_index.list_records AS l ON l.record_uri = f.record_uri
        \\LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = f.owner_did
    ++ "\n" ++ filter ++ "\nGROUP BY f.file_key";
}

/// Someone's picture, or what they put behind their page, can be the same image
/// as a cover, and is served from the same copy. Only asked about covers about to change.
const pictured =
    \\(u.file_key LIKE 'images/%' AND (
    \\  EXISTS (SELECT 1 FROM plyr_index.actor_identities AS i WHERE plyr_catalog.cover_key(i.avatar_url) = u.file_key)
    \\  OR EXISTS (SELECT 1 FROM plyr_index.profile_records AS p WHERE NOT p.deleted AND plyr_catalog.cover_key(p.avatar) = u.file_key)
    \\  OR EXISTS (SELECT 1 FROM plyr_account.preferences AS b WHERE plyr_catalog.cover_key(b.value #>> '{backdrop,image}') = u.file_key)))
;

const disagrees =
    "((c.file_key IS NOT NULL AND (u.used OR " ++ pictured ++ "))\n" ++
    "  OR (u.unused AND (c.file_key IS NULL OR NOT c.applied) AND NOT " ++ pictured ++ "))";

const due_query = "SELECT u.file_key FROM (" ++ usage("") ++ ") AS u\n" ++
    "LEFT JOIN plyr_catalog.closed_files AS c USING (file_key)\nWHERE " ++ disagrees ++ "\n" ++
    \\  AND COALESCE(c.failed_at_us, 0) <= $1
    \\ORDER BY u.used DESC, c.failed_at_us NULLS FIRST, u.file_key
    \\LIMIT $2
;

const wanted_query = "SELECT u.used OR " ++ pictured ++ " FROM (" ++ usage("WHERE f.file_key = $1") ++ ") AS u\n" ++
    "LEFT JOIN plyr_catalog.closed_files AS c USING (file_key)\nWHERE " ++ disagrees;

// Unconfirmed until the worker answers, whichever way it is asked.
const begin_query =
    \\INSERT INTO plyr_catalog.closed_files (file_key) VALUES ($1)
    \\ON CONFLICT (file_key) DO UPDATE SET applied = FALSE
    \\RETURNING nextval('plyr_catalog.file_turns')
;

/// Stands in for the audio worker: refuses older turns, as it does.
const FakeAudio = struct {
    served: std.StringHashMapUnmanaged(struct { yes: bool, turn: i64 }) = .empty,
    asked: usize = 0,
    down: bool = false,
    /// runs while an ask is on its way
    meanwhile: ?*const fn (*pg.Pool) anyerror!void = null,
    pool: *pg.Pool,

    fn audio(self: *FakeAudio) Audio {
        return .{ .context = self, .set_served_fn = setServed };
    }

    fn setServed(context: *anyopaque, file: []const u8, yes: bool, turn: i64) anyerror!void {
        const self: *FakeAudio = @ptrCast(@alignCast(context));
        self.asked += 1;
        if (self.meanwhile) |run| {
            self.meanwhile = null;
            try run(self.pool);
        }
        if (self.down) return error.WorkerUnavailable;
        const entry = try self.served.getOrPut(std.testing.allocator, file);
        if (!entry.found_existing) entry.key_ptr.* = try std.testing.allocator.dupe(u8, file);
        if (entry.found_existing and entry.value_ptr.turn > turn) return error.WorkerRefused;
        entry.value_ptr.* = .{ .yes = yes, .turn = turn };
    }

    fn serves(self: *FakeAudio, file: []const u8) bool {
        return if (self.served.get(file)) |state| state.yes else true;
    }

    fn deinit(self: *FakeAudio) void {
        var keys = self.served.keyIterator();
        while (keys.next()) |key| std.testing.allocator.free(key.*);
        self.served.deinit(std.testing.allocator);
    }
};

const Fixture = struct {
    pool: *pg.Pool,
    store: PostgresServedFilesStore,
    fake: *FakeAudio,
    now_us: i64 = 100 * std.time.us_per_s,

    /// What the loop does until nothing is left, one retry period later.
    fn sweep(self: *Fixture) !void {
        self.now_us += retry_us;
        while (true) {
            var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
            defer arena.deinit();
            var changed = false;
            for (try self.store.due(arena.allocator(), self.now_us, 20)) |file| {
                changed = switch (try self.store.settle(file, self.now_us, self.fake.audio())) {
                    .opened, .closed => true,
                    .failed, .unchanged => changed,
                };
            }
            if (!changed) return;
        }
    }

    fn publish(self: *Fixture, comptime did: []const u8, comptime rkey: []const u8, url: ?[]const u8, blob: ?[]const u8) !void {
        _ = try self.pool.exec(
            \\INSERT INTO plyr_index.track_records (record_uri, record_cid, owner_did, collection, rkey, title, artist_name,
            \\  file_type, record_created_at, audio_url, audio_blob_cid, audio_blob_media_type, audio_blob_size,
            \\  deleted, commit_rev, indexed_at_us)
            \\VALUES ('at://' || $1::text || '/c/' || $2::text, 'cid', $1, 'c', $2, 'title', 'artist', 'mp3', 'now', $3, $4::text,
            \\  CASE WHEN $4::text IS NULL THEN NULL ELSE 'audio/mpeg' END, CASE WHEN $4::text IS NULL THEN NULL ELSE 1 END, FALSE, 'r', 1)
            \\ON CONFLICT (record_uri) DO UPDATE SET record_cid = 'cid', title = 'title', artist_name = 'artist', file_type = 'mp3',
            \\  record_created_at = 'now', audio_url = EXCLUDED.audio_url, audio_blob_cid = EXCLUDED.audio_blob_cid,
            \\  audio_blob_media_type = EXCLUDED.audio_blob_media_type, audio_blob_size = EXCLUDED.audio_blob_size,
            \\  audio_space = NULL, support_gate_type = NULL, deleted = FALSE
        , .{ @as([]const u8, did), @as([]const u8, rkey), url, blob });
    }

    fn delete(self: *Fixture, comptime did: []const u8, comptime rkey: []const u8) !void {
        _ = try self.pool.exec(delete_sql, .{@as([]const u8, "at://" ++ did ++ "/c/" ++ rkey)});
    }

    fn account(self: *Fixture, comptime did: []const u8, available: bool) !void {
        _ = try self.pool.exec(
            \\INSERT INTO plyr_index.account_availability (repo_did, available, unavailable_reason, evidence_source, pds_origin, observed_at_us)
            \\VALUES ($1, $2::boolean, CASE WHEN $2::boolean THEN NULL ELSE 'deactivated' END, 'current_pds', 'https://pds.example', 1)
            \\ON CONFLICT (repo_did) DO UPDATE SET available = EXCLUDED.available, unavailable_reason = EXCLUDED.unavailable_reason
        , .{ @as([]const u8, did), available });
    }

    /// Whether a public track reads as not playable yet.
    fn hidden(self: *Fixture, comptime uri: []const u8) !bool {
        var row = (try self.pool.row("SELECT " ++ comptime @import("postgres_mirror_store.zig").fileClosed("v") ++
            " FROM plyr_index.track_records AS v WHERE v.record_uri = $1", .{@as([]const u8, uri)})).?;
        defer row.deinit() catch {};
        return row.get(bool, 0);
    }
};

const delete_sql =
    \\UPDATE plyr_index.track_records SET record_cid = NULL, title = NULL, artist_name = NULL, file_type = NULL,
    \\  record_created_at = NULL, audio_url = NULL, image_url = NULL, audio_blob_cid = NULL, audio_blob_media_type = NULL,
    \\  audio_blob_size = NULL, support_gate_type = NULL, audio_space = NULL, deleted = TRUE
    \\WHERE record_uri = $1
;

const cid_a = "b" ++ @as([58]u8, @splat('a'));
const cid_b = "b" ++ @as([58]u8, @splat('c'));
const media = "media/" ++ @as([64]u8, @splat('0')) ++ "/01234567-89ab-cdef-0123-456789abcdef";

test "a file is served exactly while a public track may use it" {
    const postgres_test_lock = @import("../testing/postgres_lock.zig");
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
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
    // the real migration makes these below
    _ = try pool.exec("DROP TABLE plyr_catalog.track_files, plyr_catalog.closed_files", .{});
    try @import("../projection/postgres_track_store.zig").createTestTable(pool);
    try @import("../account/postgres_availability_store.zig").createTestTable(pool);
    _ = try pool.exec("CREATE TABLE plyr_catalog.legacy_audio_copies (legacy_url text PRIMARY KEY, origin_url text NOT NULL)", .{});
    _ = try pool.exec("INSERT INTO plyr_catalog.legacy_audio_copies VALUES ('https://api.plyr.fm/audio/old', 'https://plyr-next-audio.x.workers.dev/audio/" ++ cid_b ++ "')", .{});

    var fake: FakeAudio = .{ .pool = pool };
    defer fake.deinit();
    var f: Fixture = .{ .pool = pool, .store = .{ .pool = pool }, .fake = &fake };

    // there before the table: a live track, and one whose account is gone
    try f.account("did:a", true);
    try f.account("did:b", true);
    try f.account("did:away", false);
    try f.publish("did:a", "1", null, cid_a);
    try f.publish("did:away", "1", "https://media.plyr.fm/" ++ media ++ "?download=1", null);
    _ = try pool.exec(@embedFile("migration_0090_track_files"), .{});
    try @import("../projection/postgres_list_store.zig").createTestTables(pool);
    try @import("../identity/postgres_actor_identity_store.zig").createTestTable(pool);
    try @import("../projection/postgres_profile_store.zig").createTestTable(pool);
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_account", .{});
    _ = try pool.exec("CREATE TABLE plyr_account.preferences (owner_did text PRIMARY KEY, value jsonb NOT NULL)", .{});
    _ = try pool.exec(@embedFile("migration_0092_cover_files"), .{});
    try f.sweep();
    try std.testing.expectEqual(@as(usize, 0), fake.asked);

    // shared by another artist: it stays while either is public
    try f.publish("did:b", "1", "https://media.plyr.fm/audio/" ++ cid_a, null);
    try f.delete("did:a", "1");
    try f.sweep();
    try std.testing.expectEqual(@as(usize, 0), fake.asked);
    _ = try pool.exec("UPDATE plyr_index.track_records SET audio_url = NULL, audio_space = 'at://space' WHERE owner_did = 'did:b'", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try std.testing.expectEqual(@as(usize, 1), fake.asked);
    // a track shared with some people isn't waiting for the public file
    var waiting = (try pool.row("SELECT " ++ comptime @import("postgres_mirror_store.zig").awaitingCopy("v") ++
        " FROM plyr_index.track_records AS v WHERE v.owner_did = 'did:b'", .{})).?;
    try std.testing.expect(!try waiting.get(bool, 0));
    try waiting.deinit();

    // public again: it waits until the worker says yes, however long that takes
    fake.down = true;
    try f.publish("did:a", "1", null, cid_a);
    try std.testing.expect(try f.hidden("at://did:a/c/1"));
    try f.sweep();
    try std.testing.expect(try f.hidden("at://did:a/c/1"));
    fake.down = false;
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try std.testing.expect(!try f.hidden("at://did:a/c/1"));

    // the account goes and comes back
    try f.account("did:a", false);
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try f.account("did:a", true);
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));

    // a record this index lost proves nothing, in either direction
    _ = try pool.exec("DELETE FROM plyr_index.track_records WHERE owner_did = 'did:a'", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try f.publish("did:a", "1", null, cid_a);

    // public again while the worker is being told to stop: it ends up served
    fake.meanwhile = struct {
        fn run(p: *pg.Pool) !void {
            _ = try p.exec("UPDATE plyr_index.track_records SET record_cid = 'cid', title = 't', artist_name = 'a', file_type = 'mp3', record_created_at = 'now', audio_blob_cid = '" ++
                cid_a ++ "', audio_blob_media_type = 'audio/mpeg', audio_blob_size = 1, deleted = FALSE WHERE record_uri = 'at://did:a/c/1'", .{});
        }
    }.run;
    try f.delete("did:a", "1");
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try std.testing.expect(!try f.hidden("at://did:a/c/1"));

    // private again while the worker is being told to start: it ends up closed
    try f.delete("did:a", "1");
    try f.sweep();
    fake.meanwhile = struct {
        fn run(p: *pg.Pool) !void {
            _ = try p.exec(delete_sql, .{@as([]const u8, "at://did:a/c/1")});
        }
    }.run;
    try f.publish("did:a", "1", null, cid_a);
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));

    // another server has the file: this one leaves it alone
    try f.publish("did:a", "1", null, cid_a);
    {
        const other = try pool.acquire();
        defer pool.release(other);
        try std.testing.expect(try flag(other, "SELECT pg_try_advisory_lock(hashtextextended('served-file:' || $1, 0))", "audio/" ++ cid_a));
        const asked = fake.asked;
        try std.testing.expectEqual(Settled.unchanged, try f.store.settle("audio/" ++ cid_a, f.now_us, fake.audio()));
        try std.testing.expectEqual(asked, fake.asked);
        try std.testing.expect(try flag(other, "SELECT pg_advisory_unlock(hashtextextended('served-file:' || $1, 0))", "audio/" ++ cid_a));
    }
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));

    // replaced while public: the old audio stays, and goes with its track; only
    // the audio the track has now comes back
    try f.publish("did:a", "1", "https://api.plyr.fm/audio/old", null);
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try f.delete("did:a", "1");
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try std.testing.expect(!fake.serves("audio/" ++ cid_b));
    try f.publish("did:a", "1", "https://api.plyr.fm/audio/old", null);
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try std.testing.expect(fake.serves("audio/" ++ cid_b));
    try std.testing.expect(!try f.hidden("at://did:a/c/1"));

    // files of an account that was already gone wait for a decision about them,
    // until it comes back
    try std.testing.expect(fake.serves(media));
    try f.account("did:away", true);
    try f.sweep();
    try std.testing.expect(fake.serves(media));
    try f.delete("did:away", "1");
    try f.sweep();
    try std.testing.expect(!fake.serves(media));

    // the first plyr.fm's files, by either address they had
    const old = "old/0123456789abcdef.mp3";
    try f.publish("did:b", "3", "https://audio.plyr.fm/audio/0123456789abcdef.mp3", null);
    _ = try pool.exec(@embedFile("migration_0091_old_site_files"), .{});
    try f.publish("did:a", "3", "https://pub-d4ed8a1e39d44dac85263d86ad5676fd.r2.dev/audio/0123456789abcdef.mp3", null);
    try f.delete("did:b", "3");
    try f.sweep();
    try std.testing.expect(fake.serves(old));
    try f.delete("did:a", "3");
    try f.sweep();
    try std.testing.expect(!fake.serves(old));

    // a cover: shared by a track and an album, and by a track only some may play
    const cover = "bafkrei" ++ @as([52]u8, @splat('d'));
    try f.publish("did:a", "4", null, cid_a);
    try f.publish("did:b", "4", null, cid_b);
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did:a&cid=" ++ cover ++ "' WHERE record_uri = 'at://did:a/c/4'", .{});
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://media.plyr.fm/images/" ++ cover ++ "?did=did:a', support_gate_type = 'any' WHERE record_uri = 'at://did:b/c/4'", .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.list_records (record_uri, record_cid, owner_did, collection, rkey, list_type, name, record_created_at, deleted, commit_rev, indexed_at_us, cover_blob_cid)
        \\VALUES ('at://did:a/l/1', 'cid', 'did:a', 'l', '1', 'album', 'album', 'now', FALSE, 'r', 1, $1)
    , .{@as([]const u8, cover)});
    try f.delete("did:a", "4");
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    _ = try pool.exec("UPDATE plyr_index.list_records SET record_cid = NULL, list_type = NULL, name = NULL, record_created_at = NULL, cover_blob_cid = NULL, deleted = TRUE", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    try f.delete("did:b", "4");
    // and by someone's picture, which outlives all three
    _ = try pool.exec("INSERT INTO plyr_index.actor_identities (did, handle, display_name, avatar_url, refreshed_at_us, next_refresh_us) VALUES ('did:c', 'c.example', 'c', 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did:c&cid=" ++ cover ++ "', 0, 0)", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    _ = try pool.exec("UPDATE plyr_index.actor_identities SET avatar_url = NULL", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("images/" ++ cover));
    // behind someone's page
    _ = try pool.exec("INSERT INTO plyr_account.preferences VALUES ('did:c', '{\"backdrop\":{\"kind\":\"image\",\"image\":\"https://plyr-next-audio.x.workers.dev/images/" ++ cover ++ "?did=did:a\"}}')", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    _ = try pool.exec("DELETE FROM plyr_account.preferences", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("images/" ++ cover));
    // taken up as a picture again, then dropped, then the track is back
    _ = try pool.exec("UPDATE plyr_index.actor_identities SET avatar_url = 'https://media.plyr.fm/images/" ++ cover ++ "?did=did:c'", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    _ = try pool.exec("UPDATE plyr_index.actor_identities SET avatar_url = NULL", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("images/" ++ cover));
    try f.publish("did:a", "4", "https://elsewhere.example/song", null);
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://media.plyr.fm/images/" ++ cover ++ "?did=did:a' WHERE record_uri = 'at://did:a/c/4'", .{});
    // a closed cover doesn't hold up the song
    try std.testing.expect(!try f.hidden("at://did:a/c/4"));
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));

    // an address elsewhere is not plyr.fm's to close
    const asked = fake.asked;
    try f.publish("did:b", "2", "https://elsewhere.example/audio/" ++ cid_a, null);
    try f.delete("did:b", "2");
    try f.sweep();
    try std.testing.expectEqual(asked, fake.asked);
}
