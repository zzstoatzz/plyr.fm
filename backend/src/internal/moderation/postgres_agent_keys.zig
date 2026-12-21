//! Agent keys (`plyr_moderation.agent_keys`, migration 0075): what an
//! operator's agent (an MCP client) presents instead of a service JWT. An
//! operator makes one while signed in, sees it once, and can revoke it; only
//! its sha-256 is kept. A key acts as its operator for reading the queue and
//! recording decisions, never for making or revoking keys.

const std = @import("std");
const pg = @import("pg");

pub const Error = error{ Unavailable, OutOfMemory, Corrupt, TooManyKeys };

pub const prefix = "plyrmod_";
const secret_bytes = 32;
pub const key_len = prefix.len + secret_bytes * 2;
pub const max_name_bytes = 64;
pub const max_active_keys = 10;

pub const Created = struct { id: i64, name: []const u8, key: []const u8 };

pub const Listed = struct {
    id: i64,
    name: []const u8,
    createdAt: i64,
    lastUsedAt: ?i64,
};

pub const Holder = struct { operator: []const u8, name: []const u8 };

/// Whether a bearer token is shaped like an agent key (and not a JWT).
pub fn looksLikeKey(token: []const u8) bool {
    if (token.len != key_len or !std.mem.startsWith(u8, token, prefix)) return false;
    for (token[prefix.len..]) |byte| if (!std.ascii.isHex(byte) or std.ascii.isUpper(byte)) return false;
    return true;
}

pub fn validName(name: []const u8) bool {
    if (name.len == 0 or name.len > max_name_bytes) return false;
    if (!std.unicode.utf8ValidateSlice(name)) return false;
    for (name) |byte| if (byte < ' ' or byte == 0x7f) return false;
    return std.mem.trim(u8, name, " ").len == name.len;
}

fn hashHex(key: []const u8) [64]u8 {
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(key, &digest, .{});
    return std.fmt.bytesToHex(digest, .lower);
}

pub fn create(pool: *pg.Pool, allocator: std.mem.Allocator, io: std.Io, operator: []const u8, name: []const u8) Error!Created {
    var secret: [secret_bytes]u8 = undefined;
    io.random(&secret);
    const hex = std.fmt.bytesToHex(secret, .lower);
    const key = std.fmt.allocPrint(allocator, prefix ++ "{s}", .{&hex}) catch return error.OutOfMemory;
    const hash = hashHex(key);

    const conn = pool.acquire() catch return error.Unavailable;
    defer pool.release(conn);
    try exec(conn, "BEGIN READ WRITE", .{});
    var committed = false;
    defer if (!committed) exec(conn, "ROLLBACK", .{}) catch {};
    try exec(conn, "SELECT pg_advisory_xact_lock(hashtext('moderation-agent-keys:' || $1))", .{operator});
    var count = (conn.row("SELECT count(*) FROM plyr_moderation.agent_keys WHERE operator_did = $1 AND revoked_at IS NULL", .{operator}) catch |err| return failed(conn, err)) orelse return error.Corrupt;
    const active = count.get(i64, 0) catch return error.Corrupt;
    count.deinit() catch {};
    if (active >= max_active_keys) return error.TooManyKeys;
    var row = (conn.row(
        "INSERT INTO plyr_moderation.agent_keys (operator_did, name, key_hash) VALUES ($1, $2, $3) RETURNING id",
        .{ operator, name, @as([]const u8, &hash) },
    ) catch |err| return failed(conn, err)) orelse return error.Corrupt;
    const id = row.get(i64, 0) catch return error.Corrupt;
    row.deinit() catch {};
    try exec(conn, "COMMIT", .{});
    committed = true;
    return .{ .id = id, .name = name, .key = key };
}

pub fn list(pool: *pg.Pool, allocator: std.mem.Allocator, operator: []const u8) Error![]Listed {
    const conn = pool.acquire() catch return error.Unavailable;
    defer pool.release(conn);
    var result = conn.query(
        \\SELECT id, name, (extract(epoch FROM created_at) * 1000)::bigint,
        \\       (extract(epoch FROM last_used_at) * 1000)::bigint
        \\FROM plyr_moderation.agent_keys
        \\WHERE operator_did = $1 AND revoked_at IS NULL ORDER BY id
    , .{operator}) catch |err| return failed(conn, err);
    defer result.deinit();
    var out: std.ArrayList(Listed) = .empty;
    while (result.next() catch return error.Unavailable) |row| {
        out.append(allocator, .{
            .id = row.get(i64, 0) catch return error.Corrupt,
            .name = allocator.dupe(u8, row.get([]const u8, 1) catch return error.Corrupt) catch return error.OutOfMemory,
            .createdAt = row.get(i64, 2) catch return error.Corrupt,
            .lastUsedAt = row.get(?i64, 3) catch return error.Corrupt,
        }) catch return error.OutOfMemory;
    }
    return out.toOwnedSlice(allocator) catch return error.OutOfMemory;
}

/// Revokes one of the operator's own keys; false when it is not theirs or already gone.
pub fn revoke(pool: *pg.Pool, operator: []const u8, id: i64) Error!bool {
    const conn = pool.acquire() catch return error.Unavailable;
    defer pool.release(conn);
    try exec(conn, "BEGIN READ WRITE", .{});
    var committed = false;
    defer if (!committed) exec(conn, "ROLLBACK", .{}) catch {};
    const affected = conn.exec(
        "UPDATE plyr_moderation.agent_keys SET revoked_at = clock_timestamp() WHERE id = $1 AND operator_did = $2 AND revoked_at IS NULL",
        .{ id, operator },
    ) catch |err| return failed(conn, err);
    try exec(conn, "COMMIT", .{});
    committed = true;
    return (affected orelse 0) == 1;
}

/// The operator and key name behind a live key, noting when it was used.
pub fn authenticate(pool: *pg.Pool, allocator: std.mem.Allocator, key: []const u8) Error!?Holder {
    if (!looksLikeKey(key)) return null;
    const hash = hashHex(key);
    const conn = pool.acquire() catch return error.Unavailable;
    defer pool.release(conn);
    try exec(conn, "BEGIN READ WRITE", .{});
    var committed = false;
    defer if (!committed) exec(conn, "ROLLBACK", .{}) catch {};
    var row = (conn.row(
        \\UPDATE plyr_moderation.agent_keys SET last_used_at = clock_timestamp()
        \\WHERE key_hash = $1 AND revoked_at IS NULL RETURNING operator_did, name
    , .{@as([]const u8, &hash)}) catch |err| return failed(conn, err)) orelse return null;
    const holder: Holder = .{
        .operator = allocator.dupe(u8, row.get([]const u8, 0) catch return error.Corrupt) catch return error.OutOfMemory,
        .name = allocator.dupe(u8, row.get([]const u8, 1) catch return error.Corrupt) catch return error.OutOfMemory,
    };
    row.deinit() catch {};
    try exec(conn, "COMMIT", .{});
    committed = true;
    return holder;
}

fn exec(conn: *pg.Conn, sql: []const u8, args: anytype) Error!void {
    _ = conn.exec(sql, args) catch |err| return failed(conn, err);
}

fn failed(conn: *pg.Conn, err: anyerror) error{Unavailable} {
    if (conn.err) |pg_err|
        std.log.err("agent key query failed: {}: {s}", .{ err, pg_err.message })
    else
        std.log.err("agent key query failed: {}", .{err});
    return error.Unavailable;
}

test "agent keys are a fixed shape, so a JWT is never mistaken for one" {
    try std.testing.expect(looksLikeKey(prefix ++ "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"));
    try std.testing.expect(!looksLikeKey(prefix ++ "0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef"));
    try std.testing.expect(!looksLikeKey(prefix ++ "0123"));
    try std.testing.expect(!looksLikeKey("eyJhbGciOiJFUzI1NksifQ.eyJpc3MiOiJkaWQ6cGxjOmEifQ.c2ln"));
    try std.testing.expect(validName("claude on my mac"));
    try std.testing.expect(!validName(""));
    try std.testing.expect(!validName(" padded"));
    try std.testing.expect(!validName("line\nbreak"));
}

test "a key acts as its operator until it is revoked" {
    const url = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const lock = @import("../testing/postgres_lock.zig");
    lock.lock(io);
    defer lock.unlock(io);
    var database = try @import("../index/postgres_track_store.zig").PostgresTrackStore.init(allocator, io, std.mem.span(url), 2);
    defer database.deinit();
    const pool = database.pool;
    try @import("postgres_log.zig").resetTestSchema(pool);
    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    const made = try create(pool, arena, io, "did:plc:nate", "claude");
    try std.testing.expect(looksLikeKey(made.key));
    const holder = (try authenticate(pool, arena, made.key)).?;
    try std.testing.expectEqualStrings("did:plc:nate", holder.operator);
    try std.testing.expectEqualStrings("claude", holder.name);
    // the key itself is never stored
    var stored = (try pool.row("SELECT key_hash FROM plyr_moderation.agent_keys WHERE id = $1", .{made.id})).?;
    try std.testing.expect(!std.mem.eql(u8, made.key[prefix.len..], try stored.get([]const u8, 0)));
    try stored.deinit();
    const listed = try list(pool, arena, "did:plc:nate");
    try std.testing.expectEqual(@as(usize, 1), listed.len);
    try std.testing.expect(listed[0].lastUsedAt != null);
    // only its operator can revoke it
    try std.testing.expect(!try revoke(pool, "did:plc:someone", made.id));
    try std.testing.expect(try revoke(pool, "did:plc:nate", made.id));
    try std.testing.expect(!try revoke(pool, "did:plc:nate", made.id));
    try std.testing.expectEqual(@as(?Holder, null), try authenticate(pool, arena, made.key));
    try std.testing.expectEqual(@as(usize, 0), (try list(pool, arena, "did:plc:nate")).len);
    for (0..max_active_keys) |_| _ = try create(pool, arena, io, "did:plc:nate", "many");
    try std.testing.expectError(error.TooManyKeys, create(pool, arena, io, "did:plc:nate", "one more"));
}
