//! Keeps plyr's copy of the records that decide space access (policies and
//! storefront receipts, see space/access_index.zig) in step with the repos.
//!
//! Live: each jetstream event for a copied collection is proven with the
//! record's `sync.getRecord` proof before its state is kept. Refresh: when
//! the ingester starts, every known owner's copied collections are read as
//! one collection proof, which also proves deletions the stream missed.
//! Nothing unproven is kept or removed; a record whose proof can't be had
//! stays as it was until its next event or refresh.

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");
const access_index = @import("../space/access_index.zig");
const json_record = @import("../atproto/json_record.zig");
const record_proof_verifier = @import("../projection/record_proof_verifier.zig");
const pds_source = @import("zat_pds_repository_source.zig");
const zat_keys = @import("zat_signing_key_resolver.zig");
const relay_candidates = @import("relay_repository_candidates.zig");
const signing_key = @import("signing_key.zig");

const log = std.log.scoped(.access_copy);
const user_agent = "plyr.fm-zig-ingester/0.1 (+https://plyr.fm)";

/// Keep one record's proven state.
pub fn keepRecord(
    index: access_index.PostgresAccessIndex,
    arena: std.mem.Allocator,
    did: []const u8,
    collection: []const u8,
    rkey: []const u8,
    state: record_proof_verifier.RecordState,
    indexed_at_us: i64,
) !void {
    const tombstone: access_index.Copy = .{
        .owner = did,
        .collection = collection,
        .rkey = rkey,
        .record_cid = null,
        .record_json = null,
        .commit_rev = state.commit_rev,
        .indexed_at_us = indexed_at_us,
    };
    const record = state.record orelse return index.put(tombstone);
    // a record JSON can't carry is one no check could read
    const json = try json_record.toJson(arena, record.value) orelse return index.put(tombstone);
    try index.put(.{
        .owner = did,
        .collection = collection,
        .rkey = rkey,
        .record_cid = try record.cid.toString(arena),
        .record_json = json,
        .commit_rev = state.commit_rev,
        .indexed_at_us = indexed_at_us,
    });
}

/// Keep every record of a proven collection state, and tombstone the kept
/// ones it no longer holds.
pub fn keepCollections(
    index: access_index.PostgresAccessIndex,
    arena: std.mem.Allocator,
    did: []const u8,
    state: record_proof_verifier.CollectionState,
    indexed_at_us: i64,
) !Kept {
    var counts: Kept = .{};
    for (index.collections) |collection| {
        var kept = try index.kept(arena, did, collection);
        for (state.records) |record| {
            if (!std.mem.eql(u8, record.collection, collection)) continue;
            const cid = try record.cid.toString(arena);
            const previous = kept.fetchRemove(record.rkey);
            if (previous) |entry| if (std.mem.eql(u8, entry.value, cid)) continue;
            const json = try json_record.toJson(arena, record.value) orelse {
                try index.put(.{ .owner = did, .collection = collection, .rkey = record.rkey, .record_cid = null, .record_json = null, .commit_rev = state.commit_rev, .indexed_at_us = indexed_at_us });
                counts.deleted += 1;
                continue;
            };
            try index.put(.{ .owner = did, .collection = collection, .rkey = record.rkey, .record_cid = cid, .record_json = json, .commit_rev = state.commit_rev, .indexed_at_us = indexed_at_us });
            counts.changed += 1;
        }
        var gone = kept.keyIterator();
        while (gone.next()) |rkey| {
            try index.put(.{ .owner = did, .collection = collection, .rkey = rkey.*, .record_cid = null, .record_json = null, .commit_rev = state.commit_rev, .indexed_at_us = indexed_at_us });
            counts.deleted += 1;
        }
    }
    return counts;
}

pub const Kept = struct { changed: usize = 0, deleted: usize = 0 };

pub const RefreshConfig = struct {
    collections: []const []const u8,
    /// whose repos hold policies: every artist with a track
    policy_collection: ?[]const u8,
    /// `listReposByCollection` origin, to find who holds receipts
    relay: []const u8,
};

/// how often the side thread proves the whole copy again
const refresh_interval_s = 6 * 60 * 60;

/// Refresh the copy on a side thread: on start, then every few hours.
pub fn spawnRefresh(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, config: RefreshConfig) void {
    if (config.collections.len == 0) return;
    const thread = std.Thread.spawn(.{}, refreshMain, .{ io, allocator, pool, config }) catch |err| {
        log.err("access copy refresh skipped, thread spawn failed: {}", .{err});
        return;
    };
    thread.detach();
}

fn refreshMain(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, config: RefreshConfig) void {
    while (true) {
        refresh(io, allocator, pool, config) catch |err| log.err("access copy refresh failed: {}", .{err});
        io.sleep(.fromSeconds(refresh_interval_s), .awake) catch return;
    }
}

fn refresh(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, config: RefreshConfig) !void {
    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const index: access_index.PostgresAccessIndex = .{ .pool = pool, .collections = config.collections };
    const owners = try ownersToRefresh(arena, io, pool, index, config);

    var identity = zat.DidResolver.init(io, allocator);
    defer identity.deinit();
    identity.transport.user_agent = user_agent;
    var transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent);
    defer transport.deinit();
    var keys: zat_keys.ZatSigningKeyResolver = .{ .resolver = &identity };
    var repositories: pds_source.ZatPdsRepositorySource = .{
        .io = io,
        .identity_resolver = &identity,
        .transport = &transport,
        .collections = config.collections,
    };
    var totals: Kept = .{};
    var failed: usize = 0;
    for (owners) |did| {
        var per_owner = std.heap.ArenaAllocator.init(allocator);
        defer per_owner.deinit();
        const kept = refreshOwner(per_owner.allocator(), index, &repositories, keys.port(), did, io) catch |err| switch (err) {
            error.OutOfMemory, error.ProjectionUnavailable => return err,
            else => {
                log.warn("access copy of {s} not refreshed: {}", .{ did, err });
                failed += 1;
                continue;
            },
        };
        totals.changed += kept.changed;
        totals.deleted += kept.deleted;
    }
    log.info("access copy refreshed: {d} accounts, {d} records changed, {d} deleted, {d} unreadable", .{ owners.len, totals.changed, totals.deleted, failed });
}

fn refreshOwner(
    arena: std.mem.Allocator,
    index: access_index.PostgresAccessIndex,
    repositories: *pds_source.ZatPdsRepositorySource,
    keys: signing_key.Resolver,
    did: []const u8,
    io: std.Io,
) !Kept {
    const fetched = try repositories.fetchCollections(arena, did);
    defer fetched.release();
    const key = try keys.resolve(arena, did, false);
    const state = record_proof_verifier.verifyCollections(arena, fetched.bytes, did, key.publicKey(), index.collections) catch |err| switch (err) {
        error.SignatureVerificationFailed => blk: {
            const fresh = try keys.resolve(arena, did, true);
            break :blk try record_proof_verifier.verifyCollections(arena, fetched.bytes, did, fresh.publicKey(), index.collections);
        },
        else => return err,
    };
    return keepCollections(index, arena, did, state, try nowMicros(io));
}

/// Artists (for policies), whoever the relay saw write a receipt, and
/// everyone the copy already holds records for.
fn ownersToRefresh(arena: std.mem.Allocator, io: std.Io, pool: *pg.Pool, index: access_index.PostgresAccessIndex, config: RefreshConfig) ![]const []const u8 {
    var seen: std.array_hash_map.String(void) = .empty;
    for (index.collections) |collection| {
        for (try index.owners(arena, collection)) |did| try seen.put(arena, did, {});
    }
    if (config.policy_collection != null) {
        var result = try pool.query(artists_sql, .{});
        defer result.deinit();
        while (try result.next()) |row| try seen.put(arena, try arena.dupe(u8, try row.get([]const u8, 0)), {});
    }
    var receipt_formats: std.ArrayList([]const u8) = .empty;
    for (index.collections) |collection| {
        if (config.policy_collection) |policy| if (std.mem.eql(u8, policy, collection)) continue;
        try receipt_formats.append(arena, collection);
    }
    if (receipt_formats.items.len != 0) {
        var relay: relay_candidates.RelayRepositoryCandidates = .{ .io = io, .relay = config.relay, .collections = receipt_formats.items };
        if (relay.source().list(arena)) |found| {
            for (found.items) |did| try seen.put(arena, did, {});
        } else |err| log.warn("receipt holders not listed by {s}: {}", .{ config.relay, err });
    }
    return seen.keys();
}

const artists_sql =
    \\SELECT DISTINCT owner_did FROM plyr_index.track_records WHERE NOT deleted
;

fn nowMicros(io: std.Io) !i64 {
    const nanoseconds = std.Io.Timestamp.now(io, .real).nanoseconds;
    if (nanoseconds < 0) return error.InvalidSystemClock;
    return std.math.cast(i64, @divFloor(nanoseconds, 1000)) orelse error.InvalidSystemClock;
}

test "a collection proof keeps changed records and tombstones the ones it no longer holds" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    const postgres_test_lock = @import("../testing/postgres_lock.zig");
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

    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const receipts = "com.example.receipt";
    const index: access_index.PostgresAccessIndex = .{ .pool = pool, .collections = &.{ "fm.plyr.policy", receipts } };
    const value: zat.cbor.Value = .{ .map = &.{.{ .key = "good", .value = .{ .text = "at://did:plc:artist/fm.plyr.list/album" } }} };
    const cid = try zat.Cid.forDagCbor(a, "receipt");
    // a kept receipt the repo no longer holds, and one it still does
    try index.put(.{ .owner = "did:plc:fan", .collection = receipts, .rkey = "3gone", .record_cid = "bafygone", .record_json = "{}", .commit_rev = "3m0000000000a", .indexed_at_us = 1 });
    try index.put(.{ .owner = "did:plc:fan", .collection = receipts, .rkey = "3same", .record_cid = try cid.toString(a), .record_json = "{\"good\":\"at://did:plc:artist/fm.plyr.list/album\"}", .commit_rev = "3m0000000000a", .indexed_at_us = 1 });
    const kept = try keepCollections(index, a, "did:plc:fan", .{
        .commit_rev = "3m0000000000b",
        .records = &.{
            .{ .collection = receipts, .rkey = "3same", .cid = cid, .value = value },
            .{ .collection = receipts, .rkey = "3new", .cid = cid, .value = value },
        },
    }, 2);
    try std.testing.expectEqual(@as(usize, 1), kept.changed);
    try std.testing.expectEqual(@as(usize, 1), kept.deleted);
    const listed = try index.list(a, "did:plc:fan", receipts);
    try std.testing.expectEqual(@as(usize, 2), listed.len);
    try std.testing.expectEqualStrings("at://did:plc:fan/com.example.receipt/3new", listed[0].object.get("uri").?.string);
    try std.testing.expectEqualStrings("at://did:plc:artist/fm.plyr.list/album", listed[0].object.get("value").?.object.get("good").?.string);
    try std.testing.expectEqualStrings("at://did:plc:fan/com.example.receipt/3same", listed[1].object.get("uri").?.string);
}
