//! PostgreSQL record of each personal queue and shared Jam room. Redis holds the live copy.

const std = @import("std");
const pg = @import("pg");
const model = @import("model.zig");
const postgres_url = @import("../index/postgres_url.zig");
const postgres_test_lock = @import("../testing/postgres_lock.zig");

pub const Records = struct {
    pool: *pg.Pool,

    pub fn init(allocator: std.mem.Allocator, io: std.Io, database_url: []const u8, pool_size: u16) !Records {
        var normalized = try postgres_url.normalize(allocator, database_url);
        defer normalized.deinit(allocator);
        const uri = try std.Uri.parse(normalized.value);
        return .{ .pool = try pg.Pool.initUri(io, allocator, uri, .{ .size = pool_size, .connect_on_init_count = 1 }) };
    }

    pub fn deinit(self: *Records) void {
        self.pool.deinit();
    }

    /// The stored state as JSON, owned by `allocator`.
    pub fn load(self: *Records, allocator: std.mem.Allocator, owner: []const u8) !?[]const u8 {
        var row = try self.pool.row(load_sql, .{owner}) orelse return null;
        defer row.deinit() catch {};
        return try allocator.dupe(u8, try row.get([]const u8, 0));
    }

    /// A Jam room's stored state as JSON, owned by `allocator`. `room` is its space uri.
    pub fn loadRoom(self: *Records, allocator: std.mem.Allocator, room: []const u8) !?[]const u8 {
        var row = try self.pool.row(load_room_sql, .{room}) orelse return null;
        defer row.deinit() catch {};
        return try allocator.dupe(u8, try row.get([]const u8, 0));
    }

    pub const Kind = enum { queues, rooms };
    pub const Entry = struct { name: []const u8, state: model.State };

    /// Saves many queues (by owner DID) or many Jam rooms (by space uri) in one round trip.
    pub fn save(self: *Records, allocator: std.mem.Allocator, kind: Kind, entries: []const Entry, now_ms: i64) !void {
        if (entries.len == 0) return;
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const names = try a.alloc([]const u8, entries.len);
        const epochs = try a.alloc([]const u8, entries.len);
        const revisions = try a.alloc(i64, entries.len);
        const states = try a.alloc([]const u8, entries.len);
        for (entries, names, epochs, revisions, states) |entry, *name, *epoch, *revision, *state| {
            name.* = entry.name;
            epoch.* = entry.state.epoch;
            revision.* = @intCast(entry.state.revision);
            state.* = try std.json.Stringify.valueAlloc(a, resting(entry.state, now_ms), .{});
        }
        _ = try self.pool.exec(switch (kind) {
            .queues => save_sql,
            .rooms => save_rooms_sql,
        }, .{ names, epochs, revisions, states });
    }
};

/// What a later session starts from: paused at the current position, owned by no device.
pub fn resting(state: model.State, now_ms: i64) model.State {
    var stored = state;
    stored.positionMs = model.positionAt(state, now_ms);
    stored.playing = false;
    if (stored.personal) |*personal| {
        personal.output = null;
        personal.disconnected = false;
        personal.devices = &.{};
    }
    return stored;
}

const load_sql =
    \\SELECT state::text FROM plyr_playback.queue_records WHERE owner_did = $1
;

const save_sql =
    \\INSERT INTO plyr_playback.queue_records (owner_did, epoch, revision, state)
    \\SELECT name, epoch, revision, state::jsonb
    \\FROM unnest($1::text[], $2::text[], $3::bigint[], $4::text[]) AS changed (name, epoch, revision, state)
    \\ORDER BY name
    \\ON CONFLICT (owner_did) DO UPDATE SET
    \\  epoch = EXCLUDED.epoch,
    \\  revision = EXCLUDED.revision,
    \\  state = EXCLUDED.state,
    \\  updated_at = clock_timestamp()
    \\WHERE plyr_playback.queue_records.epoch <> EXCLUDED.epoch
    \\   OR plyr_playback.queue_records.revision <= EXCLUDED.revision
;

const load_room_sql =
    \\SELECT state::text FROM plyr_playback.jam_room_records WHERE room = $1
;

const save_rooms_sql =
    \\INSERT INTO plyr_playback.jam_room_records (room, epoch, revision, state)
    \\SELECT name, epoch, revision, state::jsonb
    \\FROM unnest($1::text[], $2::text[], $3::bigint[], $4::text[]) AS changed (name, epoch, revision, state)
    \\ORDER BY name
    \\ON CONFLICT (room) DO UPDATE SET
    \\  epoch = EXCLUDED.epoch,
    \\  revision = EXCLUDED.revision,
    \\  state = EXCLUDED.state,
    \\  updated_at = clock_timestamp()
    \\WHERE plyr_playback.jam_room_records.epoch <> EXCLUDED.epoch
    \\   OR plyr_playback.jam_room_records.revision <= EXCLUDED.revision
;

test "a queue record keeps the newest revision of an epoch and rests paused" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    const uri = try std.Uri.parse(std.mem.span(url_z));
    var pool = try pg.Pool.initUri(io, allocator, uri, .{ .size = 1 });
    defer pool.deinit();
    var name = try pool.row("SELECT current_database()", .{}) orelse return error.MissingDatabase;
    const disposable = std.mem.eql(u8, try name.get([]const u8, 0), "zig_test");
    try name.deinit();
    if (!disposable) return error.UnsafeTestDatabase;
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_playback CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_playback CASCADE", .{}) catch null;
    _ = try pool.exec(@embedFile("migration_0035_queue_records"), .{});

    var records: Records = .{ .pool = pool };
    const owner = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    try std.testing.expect(try records.load(allocator, owner) == null);
    const track: model.Track = .{ .id = "trk_YXQ6Ly9kaWQ6cGxjOmFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWEvZm0ucGx5ci50cmFjay8zazI", .uri = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.track/3k2", .cid = "bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae", .durationMs = 60_000, .key = "current" };
    const playing: model.State = .{ .epoch = "first", .revision = 4, .queue = &.{track}, .index = 0, .occurrence = 1, .playing = true, .positionMs = 1_000, .updatedAtMs = 10_000, .personal = .{ .explicitEnd = 1, .output = .{ .clientId = "device", .connectionId = "connection" } } };
    try records.save(allocator, .queues, &.{.{ .name = owner, .state = playing }}, 15_000);
    var older = playing;
    older.revision = 3;
    older.positionMs = 50_000;
    try records.save(allocator, .queues, &.{.{ .name = owner, .state = older }}, 15_000);

    const stored = (try records.load(allocator, owner)).?;
    defer allocator.free(stored);
    const parsed = try std.json.parseFromSlice(model.State, allocator, stored, .{});
    defer parsed.deinit();
    try std.testing.expectEqual(@as(u64, 4), parsed.value.revision);
    try std.testing.expectEqual(@as(u64, 6_000), parsed.value.positionMs);
    try std.testing.expect(!parsed.value.playing);
    try std.testing.expect(parsed.value.personal.?.output == null);

    var restarted = playing;
    restarted.epoch = "second";
    restarted.revision = 0;
    try records.save(allocator, .queues, &.{.{ .name = owner, .state = restarted }}, 15_000);
    const replaced = (try records.load(allocator, owner)).?;
    defer allocator.free(replaced);
    try std.testing.expect(std.mem.find(u8, replaced, "\"second\"") != null);
}

test "a Jam room record keeps its whole queue, paused where it was" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    const uri = try std.Uri.parse(std.mem.span(url_z));
    var pool = try pg.Pool.initUri(io, allocator, uri, .{ .size = 1 });
    defer pool.deinit();
    var name = try pool.row("SELECT current_database()", .{}) orelse return error.MissingDatabase;
    const disposable = std.mem.eql(u8, try name.get([]const u8, 0), "zig_test");
    try name.deinit();
    if (!disposable) return error.UnsafeTestDatabase;
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_playback CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_playback CASCADE", .{}) catch null;
    _ = try pool.exec(@embedFile("migration_0035_queue_records"), .{});
    _ = try pool.exec(@embedFile("migration_0046_jam_room_records"), .{});

    var records: Records = .{ .pool = pool };
    const room = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/space/fm.plyr.next.jam/room1";
    try std.testing.expect(try records.loadRoom(allocator, room) == null);
    const first: model.Track = .{ .id = "trk_first", .uri = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.track/3k2", .cid = "bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae", .durationMs = 60_000, .key = "a" };
    const second: model.Track = .{ .id = "trk_second", .uri = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.track/3k3", .cid = "bafyreib2rxk3rybk3aobmv5cjuql3bm2twh4jo5uxgf5kpqcsgz7soitae", .durationMs = 90_000, .key = "b" };
    const playing: model.State = .{ .epoch = "room-epoch", .revision = 7, .queue = &.{ first, second }, .index = 1, .occurrence = 2, .playing = true, .positionMs = 1_000, .updatedAtMs = 10_000 };
    try records.save(allocator, .rooms, &.{.{ .name = room, .state = playing }}, 15_000);
    var older = playing;
    older.revision = 6;
    older.queue = &.{first};
    older.index = 0;
    try records.save(allocator, .rooms, &.{.{ .name = room, .state = older }}, 15_000);

    const stored = (try records.loadRoom(allocator, room)).?;
    defer allocator.free(stored);
    const parsed = try std.json.parseFromSlice(model.State, allocator, stored, .{});
    defer parsed.deinit();
    try std.testing.expectEqual(@as(usize, 2), parsed.value.queue.len);
    try std.testing.expectEqual(@as(u32, 1), parsed.value.index);
    try std.testing.expectEqual(@as(u64, 7), parsed.value.revision);
    try std.testing.expectEqual(@as(u64, 6_000), parsed.value.positionMs);
    try std.testing.expect(!parsed.value.playing);
    try std.testing.expect(parsed.value.personal == null);
    try std.testing.expect(try records.load(allocator, "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa") == null);
}
