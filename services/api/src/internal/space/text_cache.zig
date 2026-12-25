//! A small bounded map of owned text with an expiry per entry, shared across
//! requests. Holds what access checks may reuse for minutes: storefront DID
//! documents and receipts already verified (see network.zig).

const std = @import("std");

pub const TextCache = struct {
    const Entry = struct { expires: i64, text: []const u8 };

    allocator: std.mem.Allocator,
    io: std.Io,
    capacity: usize,
    entries: std.StringHashMapUnmanaged(Entry) = .empty,
    mutex: std.Io.Mutex = .init,

    pub fn init(allocator: std.mem.Allocator, io: std.Io, capacity: usize) TextCache {
        return .{ .allocator = allocator, .io = io, .capacity = @max(capacity, 1) };
    }

    pub fn deinit(self: *TextCache) void {
        var it = self.entries.iterator();
        while (it.next()) |entry| self.free(entry.key_ptr.*, entry.value_ptr.*);
        self.entries.deinit(self.allocator);
    }

    /// a copy in `a`, or null when absent or expired
    pub fn get(self: *TextCache, a: std.mem.Allocator, key: []const u8, now: i64) !?[]const u8 {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const entry = self.entries.get(key) orelse return null;
        if (entry.expires <= now) return null;
        return try a.dupe(u8, entry.text);
    }

    pub const Found = struct { text: []const u8, stale: bool };

    /// a copy in `a` and whether it is past `expires`, kept usable for
    /// `stale` seconds more; null when absent or older than that
    pub fn getStale(self: *TextCache, a: std.mem.Allocator, key: []const u8, now: i64, stale: i64) !?Found {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const entry = self.entries.get(key) orelse return null;
        if (entry.expires + stale <= now) return null;
        return .{ .text = try a.dupe(u8, entry.text), .stale = entry.expires <= now };
    }

    /// Keep `text` until `expires`. A full cache drops what has expired, then
    /// everything; a failed copy just leaves the value uncached.
    pub fn put(self: *TextCache, key: []const u8, text: []const u8, expires: i64, now: i64) void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        self.remove(key);
        if (self.entries.count() >= self.capacity) self.prune(now);
        if (self.entries.count() >= self.capacity) self.clear();
        const owned_key = self.allocator.dupe(u8, key) catch return;
        const owned_text = self.allocator.dupe(u8, text) catch {
            self.allocator.free(owned_key);
            return;
        };
        self.entries.put(self.allocator, owned_key, .{ .expires = expires, .text = owned_text }) catch
            self.free(owned_key, .{ .expires = expires, .text = owned_text });
    }

    /// Swap the text at `key`, if there is one, leaving when it expires alone.
    pub fn amend(self: *TextCache, key: []const u8, text: []const u8) !void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const entry = self.entries.getPtr(key) orelse return;
        const owned = try self.allocator.dupe(u8, text);
        self.allocator.free(entry.text);
        entry.text = owned;
    }

    pub fn forget(self: *TextCache, key: []const u8) void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        self.remove(key);
    }

    fn remove(self: *TextCache, key: []const u8) void {
        const old = self.entries.fetchRemove(key) orelse return;
        self.free(old.key, old.value);
    }

    fn prune(self: *TextCache, now: i64) void {
        var it = self.entries.iterator();
        while (it.next()) |entry| {
            if (entry.value_ptr.expires > now) continue;
            const key = entry.key_ptr.*;
            const value = entry.value_ptr.*;
            self.entries.removeByPtr(entry.key_ptr);
            self.free(key, value);
            it = self.entries.iterator();
        }
    }

    fn clear(self: *TextCache) void {
        var it = self.entries.iterator();
        while (it.next()) |entry| self.free(entry.key_ptr.*, entry.value_ptr.*);
        self.entries.clearRetainingCapacity();
    }

    fn free(self: *TextCache, key: []const u8, entry: Entry) void {
        self.allocator.free(key);
        self.allocator.free(entry.text);
    }
};

test "text cache copies out, expires, replaces, and stays bounded" {
    var cache = TextCache.init(std.testing.allocator, std.testing.io, 2);
    defer cache.deinit();
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    cache.put("a", "one", 100, 0);
    try std.testing.expectEqualStrings("one", (try cache.get(a, "a", 50)).?);
    try std.testing.expect(try cache.get(a, "a", 100) == null);
    cache.put("a", "two", 200, 0);
    try std.testing.expectEqualStrings("two", (try cache.get(a, "a", 150)).?);

    cache.put("b", "b", 10, 0);
    // full: the expired "b" goes first
    cache.put("c", "c", 300, 20);
    try std.testing.expect(try cache.get(a, "b", 20) == null);
    try std.testing.expectEqualStrings("two", (try cache.get(a, "a", 20)).?);
    // full of live entries: start over
    cache.put("d", "d", 300, 20);
    try std.testing.expect(try cache.get(a, "a", 20) == null);
    try std.testing.expectEqualStrings("d", (try cache.get(a, "d", 20)).?);
    cache.forget("d");
    try std.testing.expect(try cache.get(a, "d", 20) == null);
}
