//! Every track the discovery listing can show, held in memory and reread at
//! most once per `ttl_seconds`. A listing for any mix of tags is answered from
//! it, so asking for a new mix costs the database nothing. On 2026-12-22 a
//! scraper asked for about 180,000 different mixes in one morning.

const std = @import("std");
const track_store = @import("track_store.zig");
const track_cursor = @import("../identity/track_cursor.zig");
const TrackStore = track_store.TrackStore;

/// about 3 KB each, and a reread briefly holds two sets on a 256 MB machine.
/// a larger catalog is listed from the database again
pub const max_tracks = 10_000;
/// how long to leave a catalog that was too large before reading it again
const too_large_seconds = 10 * 60;
/// how long past its time a set still answers while the database can't
const stale_seconds = 5 * 60;

pub const Snapshot = struct {
    arena: std.heap.ArenaAllocator,
    /// newest first
    entries: []const track_store.CatalogEntry,
    loaded_at: i64,
    readers: usize = 0,
    replaced: bool = false,

    pub fn store(self: *Snapshot) TrackStore {
        return .{ .context = self, .get_by_uri_fn = noTrack, .list_public_fn = listOpaque, .ready_fn = isReady };
    }

    fn noTrack(_: *anyopaque, _: std.mem.Allocator, _: []const u8) TrackStore.Error!?@import("../domain/track.zig").Track {
        return error.IndexUnavailable;
    }

    fn isReady(_: *anyopaque) bool {
        return true;
    }

    fn listOpaque(context: *anyopaque, allocator: std.mem.Allocator, request: track_store.ListRequest) TrackStore.Error![]track_store.ListItem {
        const self: *Snapshot = @ptrCast(@alignCast(context));
        return list(self.entries, allocator, request);
    }
};

/// Whether `list` reads these tags the way the database does: it folds case
/// beyond ASCII and this doesn't, so those go to the database.
pub fn understands(tags: []const []const u8) bool {
    for (tags) |tag| for (tag) |byte| if (!std.ascii.isAscii(byte)) return false;
    return true;
}

const Match = struct {
    hits: usize,
    created_at_us: i64,
    uri: []const u8,
    entry: *const track_store.CatalogEntry,

    /// more of the tags first, then newest
    fn before(_: void, a: Match, b: Match) bool {
        if (a.hits != b.hits) return a.hits > b.hits;
        if (a.created_at_us != b.created_at_us) return a.created_at_us > b.created_at_us;
        return std.mem.order(u8, a.uri, b.uri) == .gt;
    }
};

/// The same page `ranked_track_sql` and the discovery query answer.
fn list(entries: []const track_store.CatalogEntry, allocator: std.mem.Allocator, request: track_store.ListRequest) TrackStore.Error![]track_store.ListItem {
    if (request.scope != .discovery) return error.IndexUnavailable;
    const ranked = request.tags.len > 1;
    // a cursor's track that is gone counts as carrying every tag, so the next
    // page repeats rows rather than skips them
    const after: ?Match = if (request.after) |cursor| .{
        .hits = if (!ranked) 0 else for (entries) |*entry| {
            if (std.mem.eql(u8, entry.item.value.record.uri, cursor.at_uri)) break shared(entry.tags, request.tags);
        } else request.tags.len,
        .created_at_us = cursor.created_at_us,
        .uri = cursor.at_uri,
        .entry = undefined,
    } else null;

    var matches: std.ArrayList(Match) = .empty;
    defer matches.deinit(allocator);
    for (entries) |*entry| {
        if (shared(entry.tags, request.hidden_tags) > 0) continue;
        if (shared(entry.item.value.moderation.account_labels, request.hidden_tags) > 0) continue;
        const hits = shared(entry.tags, request.tags);
        if (request.tags.len > 0 and hits == 0) continue;
        const match: Match = .{
            .hits = if (ranked) hits else 0,
            .created_at_us = entry.item.created_at_us,
            .uri = entry.item.value.record.uri,
            .entry = entry,
        };
        if (after) |cursor| if (!Match.before({}, cursor, match)) continue;
        try matches.append(allocator, match);
        // already newest first, so without ranking the page is complete
        if (!ranked and matches.items.len == request.limit) break;
    }
    if (ranked) std.mem.sort(Match, matches.items, {}, Match.before);

    const page = matches.items[0..@min(matches.items.len, request.limit)];
    const items = try allocator.alloc(track_store.ListItem, page.len);
    for (page, items) |match, *item| {
        item.* = match.entry.item;
        if (ranked) item.value.metadata.tags = match.entry.tags;
    }
    return items;
}

fn shared(carried: []const []const u8, wanted: []const []const u8) usize {
    var count: usize = 0;
    for (wanted) |tag| for (carried) |own| if (std.mem.eql(u8, own, tag)) {
        count += 1;
        break;
    };
    return count;
}

pub const Catalog = struct {
    allocator: std.mem.Allocator,
    io: std.Io,
    mutex: std.Io.Mutex = .init,
    current: ?*Snapshot = null,
    loading: bool = false,
    /// the last read found more than `max_tracks`
    too_large: bool = false,
    next_load: i64 = std.math.minInt(i64),

    pub fn init(allocator: std.mem.Allocator, io: std.Io) Catalog {
        return .{ .allocator = allocator, .io = io };
    }

    pub fn deinit(self: *Catalog) void {
        if (self.current) |snapshot| self.destroy(snapshot);
    }

    /// The set to read, held until `release`. One caller rereads it when it is
    /// due while the rest keep the old one; null when there is none to use.
    pub fn acquire(self: *Catalog, source: TrackStore, collection: []const u8, now: i64, ttl_seconds: i64) ?*Snapshot {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        if (!self.loading and now >= self.next_load) {
            self.loading = true;
            self.mutex.unlock(self.io);
            const loaded = self.load(source, collection, now);
            self.mutex.lockUncancelable(self.io);
            self.loading = false;
            // a failed read waits its turn too, so a struggling database isn't asked again at once
            self.next_load = now + if (self.too_large) too_large_seconds else ttl_seconds;
            if (loaded) |snapshot| {
                if (self.current) |old| {
                    old.replaced = true;
                    if (old.readers == 0) self.destroy(old);
                }
                self.current = snapshot;
            }
        }
        const snapshot = self.current orelse return null;
        if (snapshot.loaded_at + ttl_seconds + stale_seconds <= now) return null;
        snapshot.readers += 1;
        return snapshot;
    }

    pub fn release(self: *Catalog, snapshot: *Snapshot) void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        snapshot.readers -= 1;
        if (snapshot.replaced and snapshot.readers == 0) self.destroy(snapshot);
    }

    fn load(self: *Catalog, source: TrackStore, collection: []const u8, now: i64) ?*Snapshot {
        const snapshot = self.allocator.create(Snapshot) catch return null;
        snapshot.* = .{ .arena = .init(self.allocator), .entries = &.{}, .loaded_at = now };
        const entries = source.catalog(snapshot.arena.allocator(), collection, max_tracks + 1) catch |err| {
            std.log.warn("catalog read failed: {}", .{err});
            self.destroy(snapshot);
            return null;
        };
        self.too_large = entries.len > max_tracks;
        if (self.too_large) {
            std.log.warn("catalog is past {d} tracks; listing from the database", .{max_tracks});
            self.destroy(snapshot);
            return null;
        }
        std.mem.sort(track_store.CatalogEntry, entries, {}, newestFirst);
        snapshot.entries = entries;
        return snapshot;
    }

    fn newestFirst(_: void, a: track_store.CatalogEntry, b: track_store.CatalogEntry) bool {
        if (a.item.created_at_us != b.item.created_at_us) return a.item.created_at_us > b.item.created_at_us;
        return std.mem.order(u8, a.item.value.record.uri, b.item.value.record.uri) == .gt;
    }

    fn destroy(self: *Catalog, snapshot: *Snapshot) void {
        snapshot.arena.deinit();
        self.allocator.destroy(snapshot);
    }
};

/// Pages through `source` and through a set read from it, for one mix of tags,
/// and expects the same tracks with the same tags.
pub fn expectSamePages(allocator: std.mem.Allocator, source: TrackStore, collection: []const u8, tags: []const []const u8, hidden_tags: []const []const u8) !void {
    const entries = try source.catalog(allocator, collection, max_tracks);
    std.mem.sort(track_store.CatalogEntry, entries, {}, Catalog.newestFirst);
    for ([_]usize{ 1, 2, 50 }) |limit| {
        var after: ?track_cursor.Cursor = null;
        while (true) {
            const request: track_store.ListRequest = .{ .collection = collection, .scope = .discovery, .limit = limit, .after = after, .tags = tags, .hidden_tags = hidden_tags };
            const expected = try source.listPublic(allocator, request);
            const actual = try list(entries, allocator, request);
            try std.testing.expectEqualStrings(
                try std.json.Stringify.valueAlloc(allocator, expected, .{}),
                try std.json.Stringify.valueAlloc(allocator, actual, .{}),
            );
            if (expected.len < limit) break;
            const last = expected[expected.len - 1];
            after = .{ .created_at_us = last.created_at_us, .at_uri = last.value.record.uri };
        }
    }
}

const FakeSource = struct {
    reads: usize = 0,
    down: bool = false,
    tracks: usize = 0,

    fn store(self: *FakeSource) TrackStore {
        return .{ .context = self, .get_by_uri_fn = Snapshot.noTrack, .list_public_fn = Snapshot.listOpaque, .ready_fn = Snapshot.isReady, .catalog_fn = read };
    }
    fn read(context: *anyopaque, allocator: std.mem.Allocator, _: []const u8, _: usize) TrackStore.Error![]track_store.CatalogEntry {
        const self: *FakeSource = @ptrCast(@alignCast(context));
        self.reads += 1;
        return if (self.down) error.IndexUnavailable else allocator.alloc(track_store.CatalogEntry, self.tracks);
    }
};

test "the catalog is reread when due, and an old one answers while the database can't" {
    var fake: FakeSource = .{};
    var catalog: Catalog = .init(std.testing.allocator, std.testing.io);
    defer catalog.deinit();
    const first = catalog.acquire(fake.store(), "c", 100, 20).?;
    catalog.release(catalog.acquire(fake.store(), "c", 119, 20).?);
    try std.testing.expectEqual(1, fake.reads);

    // `first` is still being read when it is replaced
    const second = catalog.acquire(fake.store(), "c", 120, 20).?;
    try std.testing.expect(first != second);
    catalog.release(first);
    catalog.release(second);

    fake.down = true;
    for (0..3) |_| catalog.release(catalog.acquire(fake.store(), "c", 140, 20).?);
    try std.testing.expectEqual(3, fake.reads);
    try std.testing.expect(catalog.acquire(fake.store(), "c", 120 + 20 + stale_seconds, 20) == null);
}

test "a catalog too large to hold is left alone for a while" {
    var fake: FakeSource = .{ .tracks = max_tracks + 1 };
    var catalog: Catalog = .init(std.testing.allocator, std.testing.io);
    defer catalog.deinit();
    for ([_]i64{ 100, 120, 100 + too_large_seconds - 1 }) |now| try std.testing.expect(catalog.acquire(fake.store(), "c", now, 20) == null);
    try std.testing.expectEqual(1, fake.reads);
    fake.tracks = 0;
    catalog.release(catalog.acquire(fake.store(), "c", 100 + too_large_seconds, 20).?);
    catalog.release(catalog.acquire(fake.store(), "c", 120 + too_large_seconds, 20).?);
    try std.testing.expectEqual(3, fake.reads);
}

test "tags beyond ASCII are left to the database" {
    try std.testing.expect(understands(&.{ "drum & bass", "ai" }));
    try std.testing.expect(!understands(&.{ "ambient", "É" }));
}
