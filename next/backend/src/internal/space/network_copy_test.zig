//! Network reads answered from plyr's copy of policies and receipts.

const std = @import("std");
const pg = @import("pg");
const access_index = @import("access_index.zig");
const identity_cache = @import("identity_cache.zig");
const network = @import("network.zig");
const postgres_test_lock = @import("../testing/postgres_lock.zig");
const Network = network.Network;
const Caches = network.Caches;

test "copied collections answer from plyr's copy without reading the repo" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    postgres_test_lock.lock(std.testing.io);
    defer postgres_test_lock.unlock(std.testing.io);
    var pool = try pg.Pool.initUri(std.testing.io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 1 });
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
    const index: access_index.PostgresAccessIndex = .{ .pool = pool, .collections = &.{"fm.plyr.policy"} };
    try index.put(.{
        .owner = "did:plc:artist",
        .collection = "fm.plyr.policy",
        .rkey = "3o",
        .record_cid = "bafypolicy",
        .record_json = "{\"$type\":\"fm.plyr.policy\",\"spaces\":[\"at://did:plc:artist/space/fm.plyr.audio/3album\"],\"rule\":{\"$type\":\"fm.plyr.policy#signedIn\"}}",
        .commit_rev = "3m0000000000a",
        .indexed_at_us = 1,
    });

    // the artist's PDS is unreachable: only the copy can answer
    var caches = Caches.init(allocator, std.testing.io);
    defer caches.deinit();
    var net = Network.init(std.testing.io, allocator, "http://127.0.0.1:1");
    defer net.deinit();
    net.caches = &caches;
    const now = std.Io.Timestamp.now(std.testing.io, .real).toSeconds();
    caches.identities.put("did:plc:artist", identity_cache.Identity.init(now + 60, "https://127.0.0.1:1", "zArtistKey").?);
    net.index = &index;
    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const policies = try net.policies().list(a, "did:plc:artist", "fm.plyr.policy", "fm.plyr.audio");
    try std.testing.expectEqual(@as(usize, 1), policies.len);
    try std.testing.expectEqualStrings("at://did:plc:artist/fm.plyr.policy/3o", policies[0].uri);
    try std.testing.expectEqual(@as(usize, 1), (try net.records().list(a, "did:plc:artist", "fm.plyr.policy")).len);
    // a collection the copy doesn't hold is still read from the repo
    try std.testing.expect(std.meta.isError(net.records().list(a, "did:plc:artist", "fm.plyr.track")));
    // and without the copy, the repo is read
    net.index = null;
    caches.identities.put("did:plc:artist", identity_cache.Identity.init(now + 60, "https://127.0.0.1:1", "zArtistKey").?);
    try std.testing.expect(std.meta.isError(net.policies().list(a, "did:plc:artist", "fm.plyr.policy", "fm.plyr.audio")));
}
