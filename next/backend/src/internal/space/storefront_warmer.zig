//! Keeps the DID documents of the storefronts artists name in their receipt
//! policies read ahead, so a buyer's play never waits on a store's host. A
//! store's host can take seconds to wake (bazaar's first read after a quiet
//! spell takes 5s+); a fresh process, or a document past its stale window,
//! would otherwise make the next buyer pay that inside checkAccess.

const std = @import("std");
const network_mod = @import("network.zig");
const AccessIndex = @import("access_index.zig").PostgresAccessIndex;

const log = std.log.scoped(.storefront_warmer);

/// how often every named storefront's document is read again: well inside
/// `Caches.document_ttl` past the first stale answer, so none ages out
pub const interval_s: i64 = 5 * 60;
const max_storefronts = 64;

pub fn spawnBeside(io: std.Io, caches: *network_mod.Caches, plc_url: []const u8, index: *const AccessIndex, policy_collection: []const u8) void {
    const thread = std.Thread.spawn(.{}, run, .{ io, caches, plc_url, index, policy_collection }) catch |err| {
        log.err("storefront warmer disabled, thread spawn failed: {}", .{err});
        return;
    };
    thread.detach();
}

fn run(io: std.Io, caches: *network_mod.Caches, plc_url: []const u8, index: *const AccessIndex, policy_collection: []const u8) void {
    while (true) {
        warm(io, caches, plc_url, index, policy_collection) catch |err| log.warn("storefront documents not read ahead: {s}", .{@errorName(err)});
        io.sleep(.fromSeconds(interval_s), .awake) catch return;
    }
}

/// Read every named storefront's document now, into `caches`.
pub fn warm(io: std.Io, caches: *network_mod.Caches, plc_url: []const u8, index: *const AccessIndex, policy_collection: []const u8) !void {
    const gpa = std.heap.smp_allocator;
    var arena = std.heap.ArenaAllocator.init(gpa);
    defer arena.deinit();
    const a = arena.allocator();
    const named = try index.storefronts(a, policy_collection, max_storefronts);
    var network = network_mod.Network.init(io, gpa, plc_url);
    defer network.deinit();
    network.caches = caches;
    network.refreshing = true;
    for (named) |did| {
        // a sleeping host can miss the first read's budget and answer the next
        _ = network.records().document(a, did) catch network.records().document(a, did) catch |err|
            log.info("storefront {s} document not read ahead: {s}", .{ did, @errorName(err) });
    }
}
