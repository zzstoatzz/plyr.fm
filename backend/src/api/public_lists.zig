//! `listTracks` and `getTags`, answered from a short-lived copy. Both read the
//! same for everyone, and on 2026-12-22 a crawler opening every combination of
//! tags on the site, about thirty reads a second, took every database
//! connection and stopped the api.

const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");
const list_tracks = @import("../internal/application/list_tracks.zig");
const list_tags = @import("../internal/application/list_tags.zig");
const TrackStore = @import("../internal/index/track_store.zig").TrackStore;
const TextCache = @import("../internal/space/text_cache.zig").TextCache;

/// the api machine has 256 MB; a full page of tracks is around 100 KB
pub const capacity = 128;
const max_kept_bytes = 256 * 1024;
/// an expired copy still answers for this long while the database can't
const stale_seconds = 5 * 60;

pub const Copies = struct {
    cache: TextCache,
    /// 0 keeps nothing, as local runs and tests expect to list what they just wrote
    ttl_seconds: i64,

    pub fn init(allocator: std.mem.Allocator, io: std.Io, ttl_seconds: i64) Copies {
        return .{ .cache = .init(allocator, io, capacity), .ttl_seconds = ttl_seconds };
    }

    pub fn deinit(self: *Copies) void {
        self.cache.deinit();
    }
};

const List = enum { tracks, tags };

pub fn tracks(request: *Exchange, allocator: std.mem.Allocator, io: std.Io, copies: ?*Copies, store: ?TrackStore, collection: []const u8, cors: response.CorsPolicy, request_id: []const u8) !void {
    if (crawlsCombinations(request.header("user-agent"), request.target)) return response.apiErrorWithHeaders(request, .rate_limited, request_id, cors, &.{.{ .name = "retry-after", .value = "86400" }});
    // an artist who just published reads their own list back, so that one is never a copy
    const own = std.mem.indexOf(u8, request.target, "artist_did=") != null;
    return answer(.tracks, request, allocator, io, if (own) null else copies, store, collection, cors, request_id);
}

/// The crawler that opened every combination of the site's tags and stopped the
/// api twice on 2026-12-22. Only its combinations are refused: one tag, or none,
/// still answers, and so does everything else it reads. robots.txt asks the same.
fn crawlsCombinations(user_agent: ?[]const u8, target: []const u8) bool {
    if (!std.mem.startsWith(u8, user_agent orelse return false, "Lightpanda/")) return false;
    const at = std.mem.indexOfScalar(u8, target, '?') orelse return false;
    var count: usize = 0;
    var pairs = std.mem.splitScalar(u8, target[at + 1 ..], '&');
    while (pairs.next()) |pair| {
        if (std.mem.startsWith(u8, pair, "tag=")) count += 1;
    }
    return count > 1;
}

pub fn tags(request: *Exchange, allocator: std.mem.Allocator, io: std.Io, copies: ?*Copies, store: ?TrackStore, collection: []const u8, cors: response.CorsPolicy, request_id: []const u8) !void {
    return answer(.tags, request, allocator, io, copies, store, collection, cors, request_id);
}

fn answer(comptime which: List, request: *Exchange, allocator: std.mem.Allocator, io: std.Io, copies: ?*Copies, store: ?TrackStore, collection: []const u8, cors: response.CorsPolicy, request_id: []const u8) !void {
    const kept = if (copies) |shared| (if (shared.ttl_seconds > 0) shared else null) else null;
    const now = std.Io.Clock.real.now(io).toSeconds();
    const query = if (std.mem.indexOfScalar(u8, request.target, '?')) |at| request.target[at + 1 ..] else "";
    const key = try std.fmt.allocPrint(allocator, "{s}?{s}", .{ @tagName(which), query });
    const old = if (kept) |shared| try shared.cache.getStale(allocator, key, now, stale_seconds) else null;
    if (old) |copy| if (!copy.stale) return response.json(request, .ok, copy.text, request_id, cors);

    const result = switch (which) {
        .tracks => list_tracks.execute(allocator, store, collection, request.target),
        .tags => list_tags.execute(allocator, store, collection, request.target),
    };
    switch (result) {
        .found => |value| {
            const body = try std.json.Stringify.valueAlloc(allocator, value, .{});
            if (kept) |shared| if (body.len <= max_kept_bytes) shared.cache.put(key, body, now + shared.ttl_seconds, now);
            try response.json(request, .ok, body, request_id, cors);
        },
        .invalid_request => try response.apiError(request, .invalid_request, request_id, cors),
        .internal_error => try response.apiError(request, .internal_error, request_id, cors),
        .unavailable => {
            if (old) |copy| return response.json(request, .ok, copy.text, request_id, cors);
            try response.apiError(request, .service_unavailable, request_id, cors);
        },
    }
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

test "only that crawler's tag combinations are refused" {
    try std.testing.expect(crawlsCombinations("Lightpanda/1.0", "/xrpc?limit=24&tag=a&tag=b"));
    try std.testing.expect(!crawlsCombinations("Lightpanda/1.0", "/xrpc?limit=24&tag=a"));
    try std.testing.expect(!crawlsCombinations("Lightpanda/1.0", "/xrpc?limit=24&hidden_tag=a&hidden_tag=b"));
    try std.testing.expect(!crawlsCombinations("Mozilla/5.0", "/xrpc?tag=a&tag=b"));
    try std.testing.expect(!crawlsCombinations(null, "/xrpc?tag=a&tag=b"));
    var arena_state: std.heap.ArenaAllocator = .init(std.testing.allocator);
    defer arena_state.deinit();
    var fake: FakeStore = .{};
    var request: Exchange = .{ .method = .GET, .target = "/xrpc?tag=a&tag=b", .headers = &.{.{ .name = "User-Agent", .value = "Lightpanda/1.0" }}, .body = "", .arena = arena_state.allocator() };
    try tracks(&request, arena_state.allocator(), std.testing.io, null, fake.store(), "fm.plyr.track", .{ .allowed_origins = "" }, "req_test");
    try std.testing.expectEqual(.too_many_requests, request.response.?.status);
    try std.testing.expectEqual(0, fake.reads);
}
