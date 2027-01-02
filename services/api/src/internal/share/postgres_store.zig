//! Keeps the records in other apps that link to a track here (migration 0100).
//! Triggers turn them into notifications in the same transaction.
//!
//! Writing one again changes nothing, so a replay of the stream is free to
//! repeat itself.

const std = @import("std");
const pg = @import("pg");

/// `Refused` is this record's fault and will be again; `Unavailable` is the
/// database's, and worth waiting out.
pub const Error = error{ Refused, Unavailable };

pub const Write = struct {
    record_uri: []const u8,
    record_cid: []const u8,
    owner_did: []const u8,
    subject_uris: []const []const u8,
    legacy_ids: []const i32,
    app: []const u8,
    text: ?[]const u8,
    url: ?[]const u8,
    created_at: []const u8,
    sort_at_us: i64,
};

pub const Store = struct {
    pool: *pg.Pool,

    /// The record as it is now: links it no longer has go, new ones are added.
    /// Its place in time stays where it was first put.
    pub fn save(self: Store, write: Write) Error!void {
        return self.run(save_sql, .{
            write.record_uri, write.record_cid, write.owner_did, write.subject_uris, write.legacy_ids,
            write.app,        write.text,       write.url,       write.created_at,   write.sort_at_us,
        });
    }

    pub fn remove(self: Store, record_uri: []const u8) Error!void {
        return self.run("DELETE FROM plyr_index.share_records WHERE record_uri = $1", .{record_uri});
    }

    pub fn removeAuthor(self: Store, did: []const u8) Error!void {
        return self.run("DELETE FROM plyr_index.share_records WHERE owner_did = $1", .{did});
    }

    /// An account that is off for now takes its shares with it, and brings them back.
    pub fn setAvailable(self: Store, did: []const u8, available: bool) Error!void {
        return self.run("UPDATE plyr_index.share_records SET available = $2 WHERE owner_did = $1 AND available <> $2", .{ did, available });
    }

    fn run(self: Store, sql: []const u8, values: anytype) Error!void {
        const conn = self.pool.acquire() catch return error.Unavailable;
        defer self.pool.release(conn);
        _ = conn.exec(sql, values) catch |err| {
            if (conn.err) |refusal| {
                std.log.err("share query failed: {}: {s}", .{ err, refusal.message });
                // 22, 23: what the record says doesn't fit the table
                if (std.mem.startsWith(u8, refusal.code, "22") or std.mem.startsWith(u8, refusal.code, "23")) return error.Refused;
            } else std.log.err("share query failed: {}", .{err});
            return error.Unavailable;
        };
    }
};

/// Which records are kept and whose they are, as hashes: nearly every delete
/// in the network is of something else, and this says so without a query. A
/// false match costs one that finds nothing.
pub const Known = struct {
    hashes: std.AutoHashMapUnmanaged(u64, void) = .empty,

    pub fn load(allocator: std.mem.Allocator, pool: *pg.Pool) !Known {
        var known: Known = .{};
        errdefer known.deinit(allocator);
        var result = try pool.query("SELECT DISTINCT record_uri, owner_did FROM plyr_index.share_records", .{});
        defer result.deinit();
        while (try result.next()) |row| try known.add(allocator, try row.get([]const u8, 0), try row.get([]const u8, 1));
        return known;
    }

    pub fn deinit(self: *Known, allocator: std.mem.Allocator) void {
        self.hashes.deinit(allocator);
    }

    pub fn add(self: *Known, allocator: std.mem.Allocator, record_uri: []const u8, did: []const u8) !void {
        try self.hashes.put(allocator, hash(record_uri), {});
        try self.hashes.put(allocator, hash(did), {});
    }

    pub fn has(self: *const Known, uri_or_did: []const u8) bool {
        return self.hashes.contains(hash(uri_or_did));
    }

    fn hash(text: []const u8) u64 {
        return std.hash.Wyhash.hash(0, text);
    }
};

const save_sql =
    \\WITH subjects AS (
    \\  SELECT uri FROM (
    \\    SELECT unnest($4::text[]) AS uri
    \\    UNION SELECT record_uri FROM plyr_index.legacy_track_links WHERE legacy_id = ANY($5::int[])
    \\  ) AS linked WHERE split_part(uri, '/', 3) <> $3
    \\), dropped AS (
    \\  DELETE FROM plyr_index.share_records
    \\  WHERE record_uri = $1 AND subject_uri NOT IN (SELECT uri FROM subjects)
    \\)
    \\INSERT INTO plyr_index.share_records AS kept (record_uri, subject_uri, owner_did, record_cid,
    \\  app, text, url, record_created_at, sort_at_us)
    \\SELECT $1, uri, $3, $2, $6, $7, $8, $9, $10 FROM subjects
    \\ON CONFLICT (record_uri, subject_uri) DO UPDATE SET record_cid = EXCLUDED.record_cid,
    \\  app = EXCLUDED.app, text = EXCLUDED.text, url = EXCLUDED.url,
    \\  record_created_at = EXCLUDED.record_created_at
    \\WHERE kept.record_cid <> EXCLUDED.record_cid
;

/// Needs `plyr_index.notifications`.
pub fn createTestTables(pool: *pg.Pool) !void {
    _ = try pool.exec(@embedFile("migration_0044_legacy_track_links"), .{});
    _ = try pool.exec(@embedFile("migration_0100_share_records"), .{});
}
