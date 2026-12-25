//! Lists that read the same for everyone, answered from a short-lived copy:
//! tags, charts, playlists and suggestions as text, and tracks for any mix of
//! tags from the catalog held in memory (catalog.zig). On 2026-12-22 a crawler
//! opening every combination of tags on the site, about thirty reads a second,
//! took every database connection and stopped the api. The charts do it with
//! listeners alone: with ten times the tracks and likes of 2026-12 the home
//! page's two take over a second of a database core each time they are read.

const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");
const list_tracks = @import("../internal/application/list_tracks.zig");
const list_tags = @import("../internal/application/list_tags.zig");
const TrackStore = @import("../internal/index/track_store.zig").TrackStore;
const catalog_module = @import("../internal/index/catalog.zig");
const TextCache = @import("../internal/space/text_cache.zig").TextCache;

/// the api machine has 256 MB; a full page of tracks is around 100 KB
pub const capacity = 128;
const max_kept_bytes = 256 * 1024;
/// an expired copy still answers for this long while the database can't
const stale_seconds = 5 * 60;
/// of the 64 request handlers, how many may wait on the database for these
/// lists at once. Without a limit they all end up waiting for one of its four
/// connections and nothing else is answered, /health included
const max_reading = 16;
/// how long a copy that names tracks answers before they are looked up again,
/// so that one taken down leaves the list this soon on every server
const recheck_seconds = 3;

pub const Copies = struct {
    cache: TextCache,
    /// one per seed, so they are kept apart and can't push the shared lists out
    suggestions: TextCache,
    /// the lists in either whose tracks were looked up in the last `recheck_seconds`
    rechecked: TextCache,
    /// held across a read: however many ask, one list of each kind is read at a time
    loading: std.enums.EnumArray(List, std.Io.Mutex) = .initFill(.init),
    catalog: catalog_module.Catalog,
    /// 0 keeps nothing, as local runs and tests expect to list what they just wrote
    ttl_seconds: i64,
    reading: std.atomic.Value(u32) = .init(0),

    fn startReading(self: *Copies) bool {
        if (self.reading.fetchAdd(1, .monotonic) < max_reading) return true;
        self.doneReading();
        return false;
    }

    fn doneReading(self: *Copies) void {
        _ = self.reading.fetchSub(1, .monotonic);
    }

    pub fn init(allocator: std.mem.Allocator, io: std.Io, ttl_seconds: i64) Copies {
        return .{ .cache = .init(allocator, io, capacity), .suggestions = .init(allocator, io, capacity), .rechecked = .init(allocator, io, 2 * capacity), .catalog = .init(allocator, io), .ttl_seconds = ttl_seconds };
    }

    pub fn deinit(self: *Copies) void {
        self.cache.deinit();
        self.suggestions.deinit();
        self.rechecked.deinit();
        self.catalog.deinit();
    }
};

pub const List = enum {
    tracks,
    tags,
    chart,
    playlists,
    suggestions,

    /// How long a copy is kept. The charts cost the most to read by far, and
    /// `recheck` takes out what is removed meanwhile.
    fn seconds(self: List, ttl_seconds: i64) i64 {
        return if (self == .chart) 3 * ttl_seconds else ttl_seconds;
    }
};

pub fn tracks(request: *Exchange, allocator: std.mem.Allocator, io: std.Io, copies: ?*Copies, store: ?TrackStore, collection: []const u8, cors: response.CorsPolicy, request_id: []const u8) !void {
    // an artist who just published reads their own list back, so that one is never a copy
    const own = std.mem.find(u8, request.target, "artist_did=") != null;
    if (!own) if (copies) |shared| if (try fromCatalog(request, allocator, io, shared, store, collection, cors, request_id)) return;
    return answer(.tracks, request, allocator, io, if (own) null else copies, Tracks{ .store = store, .collection = collection }, cors, request_id);
}

const Tracks = struct {
    store: ?TrackStore,
    collection: []const u8,

    pub fn read(self: Tracks, allocator: std.mem.Allocator, target: []const u8) list_tracks.Result {
        return list_tracks.execute(allocator, self.store, self.collection, target);
    }
};

const Tags = struct {
    store: ?TrackStore,
    collection: []const u8,

    pub fn read(self: Tags, allocator: std.mem.Allocator, target: []const u8) list_tags.Result {
        return list_tags.execute(allocator, self.store, self.collection, target);
    }
};

/// false when the catalog can't answer this one and the database has to
fn fromCatalog(request: *Exchange, allocator: std.mem.Allocator, io: std.Io, shared: *Copies, store: ?TrackStore, collection: []const u8, cors: response.CorsPolicy, request_id: []const u8) !bool {
    if (shared.ttl_seconds == 0) return false;
    const options = list_tracks.parseOptions(allocator, request.target) catch return false;
    if (!catalog_module.understands(options.tags) or !catalog_module.understands(options.hidden_tags)) return false;
    const source = store orelse return false;
    if (source.catalog_fn == null) return false;
    const snapshot = shared.catalog.acquire(source, collection, std.Io.Clock.real.now(io).toSeconds(), shared.ttl_seconds) orelse return false;
    defer shared.catalog.release(snapshot);
    switch (list_tracks.executeOptions(allocator, snapshot.store(), collection, options)) {
        .found => |value| try response.json(request, .ok, try std.json.Stringify.valueAlloc(allocator, value, .{}), request_id, cors),
        else => return false,
    }
    return true;
}

pub fn tags(request: *Exchange, allocator: std.mem.Allocator, io: std.Io, copies: ?*Copies, store: ?TrackStore, collection: []const u8, cors: response.CorsPolicy, request_id: []const u8) !void {
    return answer(.tags, request, allocator, io, copies, Tags{ .store = store, .collection = collection }, cors, request_id);
}

/// Answers from the copy of this list when there is one, else from
/// `source.read`. A copy that just went out of date keeps answering while one
/// request rereads it. Only for lists that don't depend on who asks.
pub fn answer(comptime which: List, request: *Exchange, allocator: std.mem.Allocator, io: std.Io, copies: ?*Copies, source: anytype, cors: response.CorsPolicy, request_id: []const u8) !void {
    const kept = if (copies) |shared| (if (shared.ttl_seconds > 0) shared else null) else null;
    const now = std.Io.Clock.real.now(io).toSeconds();
    const query = if (std.mem.findScalar(u8, request.target, '?')) |at| request.target[at + 1 ..] else "";
    const key = try allocator.print("{s}?{s}", .{ @tagName(which), query });
    const cache = if (kept) |shared| (if (which == .suggestions) &shared.suggestions else &shared.cache) else null;
    if (@hasField(@TypeOf(source), "named_tracks")) if (kept) |shared| try recheck(shared, cache.?, allocator, key, source.named_tracks, now);
    const old = if (cache) |texts| try texts.getStale(allocator, key, now, stale_seconds) else null;
    if (old) |copy| if (!copy.stale) return response.json(request, .ok, copy.text, request_id, cors);

    if (kept) |shared| if (!shared.startReading()) return unavailable(request, old, cors, request_id);
    defer if (kept) |shared| shared.doneReading();

    const loading = if (kept) |shared| shared.loading.getPtr(which) else null;
    if (loading) |mutex| if (!mutex.tryLock()) {
        // just out of date will do; older only when the database can't answer
        if (try cache.?.getStale(allocator, key, now, kept.?.ttl_seconds)) |copy| return response.json(request, .ok, copy.text, request_id, cors);
        mutex.lockUncancelable(io);
    };
    defer if (loading) |mutex| mutex.unlock(io);
    // another request may have read it while this one waited
    if (cache) |texts| if (try texts.get(allocator, key, now)) |text| return response.json(request, .ok, text, request_id, cors);

    switch (source.read(allocator, request.target)) {
        .found => |value| {
            const body = try std.json.Stringify.valueAlloc(allocator, value, .{});
            if (kept) |shared| if (body.len <= max_kept_bytes) cache.?.put(key, body, now + which.seconds(shared.ttl_seconds), now);
            try response.json(request, .ok, body, request_id, cors);
        },
        .invalid_request => try response.apiError(request, .invalid_request, request_id, cors),
        .internal_error => try response.apiError(request, .internal_error, request_id, cors),
        .unavailable => try unavailable(request, old, cors, request_id),
    }
}

/// Where to look up the tracks a list names. A source with a field
/// `named_tracks` of this type has its copies looked over by `recheck`.
pub const NamedTracks = struct { store: ?TrackStore, collection: []const u8 };

/// Takes tracks that can no longer be listed out of the copy at `key`, so a
/// removal needn't wait for the whole list to be read again. When the database
/// can't say, the copy stays as it is.
fn recheck(shared: *Copies, cache: *TextCache, allocator: std.mem.Allocator, key: []const u8, named: NamedTracks, now: i64) !void {
    if (try shared.rechecked.get(allocator, key, now) != null) return;
    const copy = try cache.getStale(allocator, key, now, stale_seconds) orelse return;
    if (!shared.startReading()) return;
    defer shared.doneReading();
    // first, so the requests beside this one don't look too
    shared.rechecked.put(key, "", now + recheck_seconds, now);
    var list = try std.json.parseFromSliceLeaky(std.json.Value, allocator, copy.text, .{});
    const items = &list.object.getPtr("data").?.array;
    const uris = try allocator.alloc([]const u8, items.items.len);
    for (uris, items.items) |*uri, item| uri.* = trackUri(item);
    const listed = (named.store orelse return).stillListed(allocator, named.collection, uris) catch return;
    var kept: usize = 0;
    for (items.items, uris) |item, uri| {
        if (!isIn(uri, listed)) continue;
        items.items[kept] = item;
        kept += 1;
    }
    if (kept == uris.len) return;
    items.shrinkRetainingCapacity(kept);
    try cache.amend(key, try std.json.Stringify.valueAlloc(allocator, list, .{}));
}

fn isIn(uri: []const u8, uris: []const []const u8) bool {
    for (uris) |other| if (std.mem.eql(u8, uri, other)) return true;
    return false;
}

/// a chart wraps each track with its rank
fn trackUri(item: std.json.Value) []const u8 {
    const track = item.object.get("track") orelse item;
    return track.object.get("record").?.object.get("uri").?.string;
}

fn unavailable(request: *Exchange, old: ?TextCache.Found, cors: response.CorsPolicy, request_id: []const u8) !void {
    if (old) |copy| return response.json(request, .ok, copy.text, request_id, cors);
    try response.apiError(request, .service_unavailable, request_id, cors);
}

const track_store = @import("../internal/index/track_store.zig");

/// lists one tag and counts the reads; `down` is a database that can't answer
const FakeStore = struct {
    reads: usize = 0,
    down: bool = false,

    fn store(self: *FakeStore) TrackStore {
        return .{ .context = self, .get_by_uri_fn = noTrack, .list_public_fn = noTracks, .ready_fn = isReady, .tags_fn = oneTag };
    }
    fn count(context: *anyopaque) TrackStore.Error!void {
        const self: *FakeStore = @ptrCast(@alignCast(context));
        self.reads += 1;
        if (self.down) return error.IndexUnavailable;
    }
    fn noTrack(_: *anyopaque, _: std.mem.Allocator, _: []const u8) TrackStore.Error!?@import("../internal/domain/track.zig").Track {
        return null;
    }
    fn noTracks(context: *anyopaque, _: std.mem.Allocator, _: track_store.ListRequest) TrackStore.Error![]track_store.ListItem {
        try count(context);
        return &.{};
    }
    fn isReady(_: *anyopaque) bool {
        return true;
    }
    fn oneTag(context: *anyopaque, a: std.mem.Allocator, _: []const u8, _: usize, _: ?@import("../internal/identity/tag_cursor.zig").Cursor) TrackStore.Error![]const track_store.Tag {
        try count(context);
        return a.dupe(track_store.Tag, &.{.{ .name = "ambient", .track_count = 1, .total_plays = 2 }});
    }
};

fn ask(arena: std.mem.Allocator, comptime which: List, copies: ?*Copies, fake: *FakeStore, target: []const u8) !std.http.Status {
    var request: Exchange = .{ .method = .GET, .target = target, .headers = &.{}, .body = "", .arena = arena };
    try @field(@This(), @tagName(which))(&request, arena, std.testing.io, copies, fake.store(), "fm.plyr.track", .{ .allowed_origins = "" }, "req_test");
    return request.response.?.status;
}

test "a repeated list is read once, and an artist's own list every time" {
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var copies: Copies = .init(std.testing.allocator, std.testing.io, 60);
    defer copies.deinit();
    var fake: FakeStore = .{};
    for (0..3) |_| try std.testing.expectEqual(.ok, try ask(arena, .tags, &copies, &fake, "/xrpc?limit=5"));
    try std.testing.expectEqual(1, fake.reads);
    _ = try ask(arena, .tags, &copies, &fake, "/xrpc?limit=6");
    _ = try ask(arena, .tracks, &copies, &fake, "/xrpc?limit=5");
    _ = try ask(arena, .tracks, &copies, &fake, "/xrpc?limit=5");
    try std.testing.expectEqual(3, fake.reads);
    for (0..2) |_| _ = try ask(arena, .tracks, &copies, &fake, "/xrpc?artist_did=did:plc:vs3hnzq2daqbszxlysywzy54");
    try std.testing.expectEqual(5, fake.reads);
    for (0..2) |_| _ = try ask(arena, .tags, null, &fake, "/xrpc?limit=5");
    try std.testing.expectEqual(7, fake.reads);
}

test "an expired copy answers while the database can't" {
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var copies: Copies = .init(std.testing.allocator, std.testing.io, 60);
    defer copies.deinit();
    const now = std.Io.Clock.real.now(std.testing.io).toSeconds();
    copies.cache.put("tags?limit=5", "{}", now - 1, now - 61);
    var fake: FakeStore = .{ .down = true };
    try std.testing.expectEqual(.ok, try ask(arena, .tags, &copies, &fake, "/xrpc?limit=5"));
    try std.testing.expectEqual(1, fake.reads);
    try std.testing.expectEqual(.service_unavailable, try ask(arena, .tags, &copies, &fake, "/xrpc?limit=6"));
}

test "while one request rereads a list the rest get the old copy" {
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var copies: Copies = .init(std.testing.allocator, std.testing.io, 60);
    defer copies.deinit();
    const now = std.Io.Clock.real.now(std.testing.io).toSeconds();
    copies.cache.put("tags?limit=5", "{}", now - 1, now - 61);
    var fake: FakeStore = .{};
    const reading = copies.loading.getPtr(.tags);
    reading.lockUncancelable(std.testing.io);
    try std.testing.expectEqual(.ok, try ask(arena, .tags, &copies, &fake, "/xrpc?limit=5"));
    try std.testing.expectEqual(0, fake.reads);
    reading.unlock(std.testing.io);
    for (0..2) |_| try std.testing.expectEqual(.ok, try ask(arena, .tags, &copies, &fake, "/xrpc?limit=5"));
    try std.testing.expectEqual(1, fake.reads);
}

test "a chart lets go of a track taken down, and keeps still while the database can't say" {
    const Source = struct {
        named_tracks: NamedTracks,
        reads: *usize,
        const Result = union(enum) { found: struct { data: []const struct { track: struct { record: struct { uri: []const u8 } } } }, invalid_request, internal_error, unavailable };
        pub fn read(self: @This(), _: std.mem.Allocator, _: []const u8) Result {
            self.reads.* += 1;
            return .{ .found = .{ .data = &.{ .{ .track = .{ .record = .{ .uri = "at://a/t/1" } } }, .{ .track = .{ .record = .{ .uri = "at://a/t/2" } } } } } };
        }
    };
    const Listed = struct {
        fn all(_: *anyopaque, _: std.mem.Allocator, _: []const u8, uris: []const []const u8) TrackStore.Error![]const []const u8 {
            return uris;
        }
        fn first(_: *anyopaque, _: std.mem.Allocator, _: []const u8, uris: []const []const u8) TrackStore.Error![]const []const u8 {
            return uris[0..1];
        }
        fn down(_: *anyopaque, _: std.mem.Allocator, _: []const u8, _: []const []const u8) TrackStore.Error![]const []const u8 {
            return error.IndexUnavailable;
        }
    };
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var copies: Copies = .init(std.testing.allocator, std.testing.io, 60);
    defer copies.deinit();
    var fake: FakeStore = .{};
    var store = fake.store();
    var reads: usize = 0;
    const one =
        \\{"data":[{"track":{"record":{"uri":"at://a/t/1"}}}]}
    ;
    const two =
        \\{"data":[{"track":{"record":{"uri":"at://a/t/1"}}},{"track":{"record":{"uri":"at://a/t/2"}}}]}
    ;
    inline for (.{ Listed.all, Listed.down, Listed.first, Listed.down }, .{ two, two, one, one }) |listed, expected| {
        store.still_listed_fn = listed;
        copies.rechecked.forget("chart?");
        var request: Exchange = .{ .method = .GET, .target = "/xrpc", .headers = &.{}, .body = "", .arena = arena };
        try answer(.chart, &request, arena, std.testing.io, &copies, Source{ .named_tracks = .{ .store = store, .collection = "t" }, .reads = &reads }, .{ .allowed_origins = "" }, "req_test");
        try std.testing.expectEqualStrings(expected, request.response.?.body);
    }
    try std.testing.expectEqual(1, reads);
}

test "past the limit a list answers from its old copy or not at all, and an artist's own list still reads" {
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var copies: Copies = .init(std.testing.allocator, std.testing.io, 60);
    defer copies.deinit();
    const now = std.Io.Clock.real.now(std.testing.io).toSeconds();
    copies.cache.put("tags?limit=5", "{}", now - 1, now - 61);
    var fake: FakeStore = .{};
    for (0..max_reading) |_| try std.testing.expect(copies.startReading());
    try std.testing.expectEqual(.ok, try ask(arena, .tags, &copies, &fake, "/xrpc?limit=5"));
    try std.testing.expectEqual(.service_unavailable, try ask(arena, .tags, &copies, &fake, "/xrpc?limit=6"));
    try std.testing.expectEqual(0, fake.reads);
    try std.testing.expectEqual(.ok, try ask(arena, .tracks, &copies, &fake, "/xrpc?artist_did=did:plc:vs3hnzq2daqbszxlysywzy54"));
    copies.doneReading();
    try std.testing.expectEqual(.ok, try ask(arena, .tags, &copies, &fake, "/xrpc?limit=6"));
    try std.testing.expectEqual(max_reading - 1, copies.reading.load(.monotonic));
}

test "any mix of tags is answered from one read of the catalog" {
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var copies: Copies = .init(std.testing.allocator, std.testing.io, 60);
    defer copies.deinit();
    const Source = struct {
        fn read(context: *anyopaque, _: std.mem.Allocator, _: []const u8, _: usize) TrackStore.Error![]track_store.CatalogEntry {
            try FakeStore.count(context);
            return &.{};
        }
    };
    var fake: FakeStore = .{};
    var store = fake.store();
    store.catalog_fn = Source.read;
    // even with every database place taken
    for (0..max_reading) |_| _ = copies.startReading();
    for ([_][]const u8{ "", "?tag=a", "?tag=a&tag=b", "?tag=b&tag=c&limit=3" }) |query| {
        var request: Exchange = .{ .method = .GET, .target = try std.mem.concat(arena, u8, &.{ "/xrpc", query }), .headers = &.{}, .body = "", .arena = arena };
        try tracks(&request, arena, std.testing.io, &copies, store, "fm.plyr.track", .{ .allowed_origins = "" }, "req_test");
        try std.testing.expectEqual(.ok, request.response.?.status);
    }
    try std.testing.expectEqual(1, fake.reads);
}
