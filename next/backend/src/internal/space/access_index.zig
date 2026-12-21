//! plyr's copy of the public records that decide who opens a gated space:
//! the artists' policies and the storefront receipts buyers hold. The records
//! stay in their owners' repos and stay the authority. The ingester copies
//! each one after proving it against its repo's signed commit, so the copy is
//! a derived index, rebuilt by reading the repos again (migration 0079).
//!
//! checkAccess asks the copy first, so a play waits on no other server. A
//! copy that can't say yes is never the last word: the check then reads the
//! repos live (api/managed_space.zig).

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");
const providers = @import("providers.zig");
const postgres_test_lock = @import("../testing/postgres_lock.zig");

/// One record's proven state. A null `record_json` is a deleted record.
pub const Copy = struct {
    owner: []const u8,
    collection: []const u8,
    rkey: []const u8,
    record_cid: ?[]const u8,
    record_json: ?[]const u8,
    commit_rev: []const u8,
    indexed_at_us: i64,
};

pub const PostgresAccessIndex = struct {
    pool: *pg.Pool,
    /// the collections copied; any other is read live
    collections: []const []const u8,

    pub fn covers(self: *const PostgresAccessIndex, collection: []const u8) bool {
        for (self.collections) |copied| if (std.mem.eql(u8, copied, collection)) return true;
        return false;
    }

    /// `owner`'s live records in `collection`, shaped like listRecords
    /// entries (`{uri, cid, value}`), in rkey order. `error.CopyUnproven`
    /// when an event in it couldn't be proven: read the repo instead.
    pub fn list(self: *const PostgresAccessIndex, a: std.mem.Allocator, owner: []const u8, collection: []const u8) ![]const std.json.Value {
        var result = try self.pool.query(list_sql, .{ owner, collection });
        defer result.deinit();
        var out: std.ArrayList(std.json.Value) = .empty;
        var unproven = false;
        while (try result.next()) |row| {
            if (try row.get(bool, 3)) unproven = true;
            if (unproven) continue;
            const rkey = try row.get([]const u8, 0);
            const cid = (try row.get(?[]const u8, 1)) orelse continue;
            const json = (try row.get(?[]const u8, 2)) orelse continue;
            var entry: std.json.ObjectMap = .empty;
            try entry.put(a, "uri", .{ .string = try std.fmt.allocPrint(a, "at://{s}/{s}/{s}", .{ owner, collection, rkey }) });
            try entry.put(a, "cid", .{ .string = try a.dupe(u8, cid) });
            try entry.put(a, "value", try std.json.parseFromSliceLeaky(std.json.Value, a, try a.dupe(u8, json), .{}));
            try out.append(a, .{ .object = entry });
        }
        if (unproven) return error.CopyUnproven;
        return out.toOwnedSlice(a);
    }

    /// Keep a proven record state unless a newer one is already kept.
    pub fn put(self: *const PostgresAccessIndex, copy: Copy) !void {
        if ((copy.record_cid == null) != (copy.record_json == null)) return error.InvalidCopy;
        _ = try self.pool.exec(put_sql, .{
            copy.owner,
            copy.collection,
            copy.rkey,
            copy.record_cid,
            copy.record_json,
            copy.record_json == null,
            copy.commit_rev,
            copy.indexed_at_us,
        });
    }

    /// An event for this record couldn't be proven: until a proven state
    /// arrives, checks read `owner`'s `collection` from the repo.
    pub fn distrust(self: *const PostgresAccessIndex, owner: []const u8, collection: []const u8, rkey: []const u8, indexed_at_us: i64) !void {
        _ = try self.pool.exec(distrust_sql, .{ owner, collection, rkey, indexed_at_us });
    }

    /// rkey → cid of `owner`'s live copies in `collection`, so a refresh can
    /// skip the records that didn't change.
    pub fn kept(self: *const PostgresAccessIndex, a: std.mem.Allocator, owner: []const u8, collection: []const u8) !std.StringHashMapUnmanaged([]const u8) {
        var result = try self.pool.query(kept_sql, .{ owner, collection });
        defer result.deinit();
        var out: std.StringHashMapUnmanaged([]const u8) = .empty;
        while (try result.next()) |row| {
            try out.put(a, try a.dupe(u8, try row.get([]const u8, 0)), try a.dupe(u8, try row.get([]const u8, 1)));
        }
        return out;
    }

    /// The storefront DIDs live receipt policies in `policy_collection` name
    /// (`issuer`, or `storefront` in the older shape policy.zig still reads).
    pub fn storefronts(self: *const PostgresAccessIndex, a: std.mem.Allocator, policy_collection: []const u8, limit: usize) ![]const []const u8 {
        var result = try self.pool.query(storefronts_sql, .{ policy_collection, @as(i64, @intCast(limit)) });
        defer result.deinit();
        var out: std.ArrayList([]const u8) = .empty;
        while (try result.next()) |row| try out.append(a, try a.dupe(u8, try row.get([]const u8, 0)));
        return out.toOwnedSlice(a);
    }

    /// Every account with a live copy in `collection`.
    pub fn owners(self: *const PostgresAccessIndex, a: std.mem.Allocator, collection: []const u8) ![]const []const u8 {
        var result = try self.pool.query(owners_sql, .{collection});
        defer result.deinit();
        var out: std.ArrayList([]const u8) = .empty;
        while (try result.next()) |row| try out.append(a, try a.dupe(u8, try row.get([]const u8, 0)));
        return out.toOwnedSlice(a);
    }
};

/// What plyr copies: the policy collection, and the record type of each
/// receipt provider `RECEIPT_PROVIDERS` switches on.
pub fn collections(a: std.mem.Allocator, policy_collection: ?[]const u8, config: providers.Config) ![]const []const u8 {
    var out: std.ArrayList([]const u8) = .empty;
    if (policy_collection) |collection| try out.append(a, collection);
    for (providers.builtin) |verifier| {
        for (config.enabled) |id| if (std.mem.eql(u8, id, verifier.id)) {
            try out.append(a, verifier.format);
            break;
        };
    }
    for (out.items) |collection| if (zat.Nsid.parse(collection) == null) return error.InvalidCollection;
    return out.toOwnedSlice(a);
}

/// `collections` for this deployment's environment, living as long as the
/// process. None without a policy collection (no managed spaces).
pub fn configured(policy_collection: ?[]const u8) ![]const []const u8 {
    if (policy_collection == null) return &.{};
    const a = std.heap.page_allocator;
    return collections(a, policy_collection, try providers.Config.fromEnv(a));
}

const storefronts_sql =
    \\SELECT DISTINCT named FROM (
    \\  SELECT COALESCE(record_json::jsonb #>> '{rule,issuer}', record_json::jsonb #>> '{rule,storefront}') AS named
    \\  FROM plyr_index.access_records
    \\  WHERE collection = $1 AND NOT deleted
    \\) policies
    \\WHERE named LIKE 'did:%'
    \\ORDER BY named
    \\LIMIT $2
;

const list_sql =
    \\SELECT rkey, record_cid, record_json, unproven FROM plyr_index.access_records
    \\WHERE owner_did = $1 AND collection = $2 AND (NOT deleted OR unproven)
    \\ORDER BY rkey
;

const put_sql =
    \\INSERT INTO plyr_index.access_records AS kept
    \\  (owner_did, collection, rkey, record_cid, record_json, deleted, commit_rev, indexed_at_us)
    \\VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    \\ON CONFLICT (owner_did, collection, rkey) DO UPDATE SET
    \\  record_cid = excluded.record_cid,
    \\  record_json = excluded.record_json,
    \\  deleted = excluded.deleted,
    \\  commit_rev = excluded.commit_rev,
    \\  indexed_at_us = excluded.indexed_at_us,
    \\  unproven = false
    \\WHERE excluded.commit_rev >= kept.commit_rev
;

// a new row is an unproven tombstone at the lowest rev, so any proven state replaces it
const distrust_sql =
    \\INSERT INTO plyr_index.access_records
    \\  (owner_did, collection, rkey, record_cid, record_json, deleted, commit_rev, indexed_at_us, unproven)
    \\VALUES ($1, $2, $3, NULL, NULL, true, '', $4, true)
    \\ON CONFLICT (owner_did, collection, rkey) DO UPDATE SET unproven = true
;

const kept_sql =
    \\SELECT rkey, CASE WHEN unproven THEN '' ELSE record_cid END FROM plyr_index.access_records
    \\WHERE owner_did = $1 AND collection = $2 AND (NOT deleted OR unproven)
;

const owners_sql =
    \\SELECT DISTINCT owner_did FROM plyr_index.access_records
    \\WHERE collection = $1 AND (NOT deleted OR unproven) ORDER BY owner_did
;

test "copied collections: the policy collection and each enabled receipt format" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const none = try collections(a, "fm.plyr.policy", .{});
    try std.testing.expectEqual(@as(usize, 1), none.len);
    const enabled = [_][]const u8{"bazaar"};
    const both = try collections(a, "fm.plyr.policy", .{ .enabled = &enabled });
    try std.testing.expectEqual(@as(usize, 2), both.len);
    try std.testing.expectEqualStrings(providers.builtin[0].format, both[1]);
}

test "the copy keeps the newest proven state and lists live records like listRecords" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    var pool = try pg.Pool.initUri(io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 1 });
    defer pool.deinit();
    {
        var row = try pool.row("SELECT current_database()", .{}) orelse return error.MissingDatabase;
        defer row.deinit() catch {};
        if (!std.mem.eql(u8, try row.get([]const u8, 0), "zig_test")) return error.UnsafeTestDatabase;
    }
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    _ = try pool.exec(@embedFile("migration_0079_access_records"), .{});

    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const index: PostgresAccessIndex = .{ .pool = pool, .collections = &.{"fm.plyr.policy"} };
    try std.testing.expect(index.covers("fm.plyr.policy"));
    try std.testing.expect(!index.covers("fm.plyr.track"));

    try index.put(.{ .owner = "did:plc:artist", .collection = "fm.plyr.policy", .rkey = "3b", .record_cid = "bafyb", .record_json = "{\"n\":2}", .commit_rev = "3m000000000b2", .indexed_at_us = 2 });
    try index.put(.{ .owner = "did:plc:artist", .collection = "fm.plyr.policy", .rkey = "3a", .record_cid = "bafya", .record_json = "{\"n\":1}", .commit_rev = "3m000000000a2", .indexed_at_us = 2 });
    // an older state arriving late changes nothing
    try index.put(.{ .owner = "did:plc:artist", .collection = "fm.plyr.policy", .rkey = "3a", .record_cid = "bafyold", .record_json = "{\"n\":0}", .commit_rev = "3m000000000a1", .indexed_at_us = 3 });
    const listed = try index.list(a, "did:plc:artist", "fm.plyr.policy");
    try std.testing.expectEqual(@as(usize, 2), listed.len);
    try std.testing.expectEqualStrings("at://did:plc:artist/fm.plyr.policy/3a", listed[0].object.get("uri").?.string);
    try std.testing.expectEqualStrings("bafya", listed[0].object.get("cid").?.string);
    try std.testing.expectEqual(@as(i64, 1), listed[0].object.get("value").?.object.get("n").?.integer);

    // a proven delete tombstones
    try index.put(.{ .owner = "did:plc:artist", .collection = "fm.plyr.policy", .rkey = "3a", .record_cid = null, .record_json = null, .commit_rev = "3m000000000a3", .indexed_at_us = 4 });
    const after = try index.list(a, "did:plc:artist", "fm.plyr.policy");
    try std.testing.expectEqual(@as(usize, 1), after.len);
    try std.testing.expectEqualStrings("bafyb", after[0].object.get("cid").?.string);
    var cids = try index.kept(a, "did:plc:artist", "fm.plyr.policy");
    try std.testing.expectEqual(@as(u32, 1), cids.count());
    try std.testing.expectEqualStrings("bafyb", cids.get("3b").?);
    try std.testing.expectEqual(@as(usize, 1), (try index.owners(a, "fm.plyr.policy")).len);

    // an unprovable event sends checks to the repo until a proven state lands
    try index.distrust("did:plc:artist", "fm.plyr.policy", "3b", 6);
    try std.testing.expectError(error.CopyUnproven, index.list(a, "did:plc:artist", "fm.plyr.policy"));
    var rewrite = try index.kept(a, "did:plc:artist", "fm.plyr.policy");
    try std.testing.expectEqualStrings("", rewrite.get("3b").?);
    try index.put(.{ .owner = "did:plc:artist", .collection = "fm.plyr.policy", .rkey = "3b", .record_cid = "bafyb2", .record_json = "{\"n\":3}", .commit_rev = "3m000000000b3", .indexed_at_us = 7 });
    try std.testing.expectEqual(@as(usize, 1), (try index.list(a, "did:plc:artist", "fm.plyr.policy")).len);
    // a record never seen before, unprovable, also sends checks to the repo
    try index.distrust("did:plc:artist", "fm.plyr.policy", "3new", 8);
    try std.testing.expectError(error.CopyUnproven, index.list(a, "did:plc:artist", "fm.plyr.policy"));
    try index.put(.{ .owner = "did:plc:artist", .collection = "fm.plyr.policy", .rkey = "3new", .record_cid = null, .record_json = null, .commit_rev = "3m000000000n1", .indexed_at_us = 9 });
    try std.testing.expectEqual(@as(usize, 1), (try index.list(a, "did:plc:artist", "fm.plyr.policy")).len);
    try std.testing.expectError(error.InvalidCopy, index.put(.{ .owner = "did:plc:artist", .collection = "fm.plyr.policy", .rkey = "3c", .record_cid = "bafyc", .record_json = null, .commit_rev = "3m000000000c1", .indexed_at_us = 5 }));
}

test "storefronts: every DID a live receipt policy names, once" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    var pool = try pg.Pool.initUri(io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 1 });
    defer pool.deinit();
    {
        var row = try pool.row("SELECT current_database()", .{}) orelse return error.MissingDatabase;
        defer row.deinit() catch {};
        if (!std.mem.eql(u8, try row.get([]const u8, 0), "zig_test")) return error.UnsafeTestDatabase;
    }
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    _ = try pool.exec(@embedFile("migration_0079_access_records"), .{});

    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const index: PostgresAccessIndex = .{ .pool = pool, .collections = &.{"fm.plyr.policy"} };
    const policies = [_]struct { owner: []const u8, rkey: []const u8, json: ?[]const u8 }{
        .{ .owner = "did:plc:a", .rkey = "3a", .json = "{\"rule\":{\"format\":\"x.receipt\",\"issuer\":\"did:web:shop.example\",\"good\":\"at://did:plc:a/x/1\"}}" },
        .{ .owner = "did:plc:b", .rkey = "3b", .json = "{\"rule\":{\"format\":\"x.receipt\",\"issuer\":\"did:web:shop.example\",\"good\":\"at://did:plc:b/x/1\"}}" },
        // the older shape
        .{ .owner = "did:plc:c", .rkey = "3c", .json = "{\"rule\":{\"provider\":\"bazaar\",\"storefront\":\"did:web:bazaar.example\",\"product\":\"at://did:plc:c/x/1\"}}" },
        .{ .owner = "did:plc:d", .rkey = "3d", .json = "{\"rule\":{\"$type\":\"fm.plyr.policy#signedIn\"}}" },
        .{ .owner = "did:plc:e", .rkey = "3e", .json = "{\"rule\":{\"issuer\":\"https://not-a-did.example\"}}" },
        // deleted
        .{ .owner = "did:plc:f", .rkey = "3f", .json = null },
    };
    for (policies) |p| try index.put(.{ .owner = p.owner, .collection = "fm.plyr.policy", .rkey = p.rkey, .record_cid = if (p.json != null) "bafy" else null, .record_json = p.json, .commit_rev = "3m000000000a1", .indexed_at_us = 1 });
    try index.put(.{ .owner = "did:plc:buyer", .collection = "x.receipt", .rkey = "3r", .record_cid = "bafy", .record_json = "{\"rule\":{\"issuer\":\"did:web:elsewhere.example\"}}", .commit_rev = "3m000000000a1", .indexed_at_us = 1 });
    const named = try index.storefronts(a, "fm.plyr.policy", 64);
    try std.testing.expectEqual(@as(usize, 2), named.len);
    try std.testing.expectEqualStrings("did:web:bazaar.example", named[0]);
    try std.testing.expectEqualStrings("did:web:shop.example", named[1]);
    try std.testing.expectEqual(@as(usize, 1), (try index.storefronts(a, "fm.plyr.policy", 1)).len);
}
