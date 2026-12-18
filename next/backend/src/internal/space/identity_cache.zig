//! What every access check asks of a DID document (its PDS and its
//! `#atproto` key), kept across requests so a check does not wait on
//! plc.directory for the same accounts each time. Past `ttl_seconds` an entry
//! is stale: it still answers while network.zig reads it again on the side,
//! so age never makes a play wait; past `stale_seconds` it is gone. A key
//! that fails a signature, or a PDS that fails a read, is forgotten and read
//! again (see managed_space.zig and network.zig).

const std = @import("std");
const lru = @import("../cache/lru.zig");

pub const ttl_seconds: i64 = 60 * 60;
pub const stale_seconds: i64 = 7 * 24 * 60 * 60;

pub const Hit = struct { identity: Identity, stale: bool };

/// fixed buffers, since the LRU never frees its values
pub const Identity = struct {
    expires: i64,
    pds_buffer: [256]u8 = undefined,
    pds_len: u16 = 0,
    key_buffer: [128]u8 = undefined,
    key_len: u8 = 0,

    pub fn pds(self: *const Identity) ?[]const u8 {
        return if (self.pds_len == 0) null else self.pds_buffer[0..self.pds_len];
    }

    pub fn key(self: *const Identity) ?[]const u8 {
        return if (self.key_len == 0) null else self.key_buffer[0..self.key_len];
    }

    /// null when either value is too long to keep; the caller then just doesn't cache
    pub fn init(expires: i64, pds_endpoint: ?[]const u8, signing_key: ?[]const u8) ?Identity {
        var out: Identity = .{ .expires = expires };
        if (pds_endpoint) |value| {
            if (value.len == 0 or value.len > out.pds_buffer.len) return null;
            @memcpy(out.pds_buffer[0..value.len], value);
            out.pds_len = @intCast(value.len);
        }
        if (signing_key) |value| {
            if (value.len == 0 or value.len > out.key_buffer.len) return null;
            @memcpy(out.key_buffer[0..value.len], value);
            out.key_len = @intCast(value.len);
        }
        return out;
    }
};

pub const IdentityCache = struct {
    entries: lru.Lru(Identity),

    pub fn init(allocator: std.mem.Allocator, io: std.Io, capacity: usize) IdentityCache {
        return .{ .entries = .init(allocator, io, capacity) };
    }

    pub fn deinit(self: *IdentityCache) void {
        self.entries.deinit();
    }

    /// fresh until `expires`, stale (still usable, worth reading again)
    /// until `stale_seconds` after it, then gone
    pub fn get(self: *IdentityCache, did: []const u8, now: i64) ?Hit {
        const found = self.entries.get(did) orelse return null;
        if (found.expires + stale_seconds <= now) {
            _ = self.entries.remove(did);
            return null;
        }
        return .{ .identity = found, .stale = found.expires <= now };
    }

    pub fn put(self: *IdentityCache, did: []const u8, identity: Identity) void {
        // a cache that cannot grow still answers from the network
        self.entries.put(did, identity) catch {};
    }

    /// true when something was kept, so a retry would read fresh
    pub fn forget(self: *IdentityCache, did: []const u8) bool {
        return self.entries.remove(did);
    }
};

test "identities expire, are forgotten on demand, and refuse values that don't fit" {
    var cache = IdentityCache.init(std.testing.allocator, std.testing.io, 4);
    defer cache.deinit();
    cache.put("did:plc:a", Identity.init(100, "https://pds.example", "zKey").?);
    const hit = cache.get("did:plc:a", 50).?;
    try std.testing.expect(!hit.stale);
    try std.testing.expectEqualStrings("https://pds.example", hit.identity.pds().?);
    try std.testing.expectEqualStrings("zKey", hit.identity.key().?);
    try std.testing.expect(cache.get("did:plc:a", 100).?.stale);
    try std.testing.expect(cache.get("did:plc:a", 100 + stale_seconds) == null);
    try std.testing.expect(!cache.forget("did:plc:a"));

    cache.put("did:plc:b", Identity.init(100, null, "zKey").?);
    try std.testing.expect(cache.get("did:plc:b", 1).?.identity.pds() == null);
    try std.testing.expect(cache.forget("did:plc:b"));
    try std.testing.expect(cache.get("did:plc:b", 1) == null);

    const long: [300]u8 = @splat('x');
    try std.testing.expect(Identity.init(1, &long, null) == null);
}
