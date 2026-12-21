//! Production's API answered `/audio/{file_id}` and `/tracks/{id}`, and records,
//! embeds, stream overlays and other apps still name them on api.plyr.fm. Once
//! that host points here they resolve to next: audio to its public copy, a track
//! to its getTrack.

const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");
const legacy_audio = @import("../internal/index/postgres_legacy_audio_store.zig");
const query = @import("../internal/http/query.zig");

pub const Route = union(enum) {
    audio: []const u8,
    track: []const u8,
    /// `/tracks/{id}/play`: gone; plays are counted with `recordPlay` by AT-URI
    play: []const u8,
    /// a path and the XRPC method (or plyr.fm page) that answers it now
    moved: Moved,
};

pub const Moved = struct {
    /// method under `{namespace}.unspecced.`, or a plyr.fm page when `page`
    method: []const u8,
    /// a path segment passed on as this parameter
    param: ?[]const u8 = null,
    value: []const u8 = "",
    /// carry these parameters over from the old query, renamed
    carry: []const Carry = &.{},
    page: bool = false,
};

pub const Carry = struct { from: []const u8, to: []const u8 };

const page_carry: []const Carry = &.{ .{ .from = "limit", .to = "limit" }, .{ .from = "cursor", .to = "cursor" } };

pub fn match(path: []const u8) ?Route {
    if (segment(path, "/audio/")) |file_id| return .{ .audio = file_id };
    if (std.mem.eql(u8, path, "/health/freshness")) return .{ .moved = .{ .method = "getIngestStatus" } };
    if (std.mem.eql(u8, path, "/tracks/by-uri")) return .{ .moved = .{ .method = "getTrack", .carry = &.{.{ .from = "uri", .to = "uri" }} } };
    if (std.mem.eql(u8, path, "/tracks/tags")) return .{ .moved = .{ .method = "getTags", .carry = page_carry } };
    if (std.mem.eql(u8, path, "/tracks/top")) return .{ .moved = .{ .method = "getTrackChart", .carry = &.{.{ .from = "limit", .to = "limit" }} } };
    if (std.mem.eql(u8, path, "/tracks") or std.mem.eql(u8, path, "/tracks/")) return .{ .moved = .{ .method = "listTracks", .carry = page_carry } };
    if (std.mem.eql(u8, path, "/search") or std.mem.eql(u8, path, "/search/")) return .{ .moved = .{ .method = "search", .carry = &.{ .{ .from = "q", .to = "q" }, .{ .from = "limit", .to = "limit" } } } };
    if (segment(path, "/tracks/tags/")) |tag| return .{ .moved = .{ .method = "listTracks", .param = "tag", .value = tag, .carry = page_carry } };
    if (segment(path, "/artists/by-handle/")) |actor| return .{ .moved = .{ .method = "getArtist", .param = "actor", .value = actor } };
    if (std.mem.startsWith(u8, path, "/users/")) {
        const rest = path["/users/".len..];
        if (std.mem.endsWith(u8, rest, "/likes")) {
            const actor = rest[0 .. rest.len - "/likes".len];
            if (actor.len != 0 and std.mem.indexOfScalar(u8, actor, '/') == null)
                return .{ .moved = .{ .method = "getActorLikes", .param = "actor", .value = actor, .carry = page_carry } };
        }
    }
    if (std.mem.startsWith(u8, path, "/albums/")) {
        // the album page on plyr.fm already matches an old slug to the album
        var parts = std.mem.splitScalar(u8, path["/albums/".len..], '/');
        const owner = parts.next() orelse return null;
        const slug = parts.next() orelse return null;
        if (owner.len == 0 or slug.len == 0 or parts.next() != null) return null;
        return .{ .moved = .{ .method = owner, .value = slug, .page = true } };
    }
    if (std.mem.startsWith(u8, path, "/tracks/")) {
        var parts = std.mem.splitScalar(u8, path["/tracks/".len..], '/');
        const id = parts.next().?;
        if (id.len == 0) return null;
        for (id) |c| if (!std.ascii.isDigit(c)) return null;
        const tail = parts.next() orelse return .{ .track = id };
        if (std.mem.eql(u8, tail, "play") and parts.next() == null) return .{ .play = id };
    }
    return null;
}

fn segment(path: []const u8, prefix: []const u8) ?[]const u8 {
    if (!std.mem.startsWith(u8, path, prefix)) return null;
    const rest = path[prefix.len..];
    if (rest.len == 0 or std.mem.indexOfScalar(u8, rest, '/') != null) return null;
    return rest;
}

const public_headers: []const std.http.Header = &.{
    .{ .name = "access-control-allow-origin", .value = "*" },
};

const play_gone =
    \\{"error":"Gone","message":"this route is gone. count a play with POST /xrpc/fm.plyr.unspecced.recordPlay?uri=&occurrence=&listener=, and read tracks with fm.plyr.unspecced.getTrack; see https://docs.plyr.fm/developers/migrating/"}
;

/// Where a moved path lives now: `/xrpc/{namespace}.unspecced.{method}` with the
/// path segment and carried parameters, or the plyr.fm album page.
pub fn location(allocator: std.mem.Allocator, moved: Moved, namespace: []const u8, target: []const u8) ![]const u8 {
    if (moved.page) return std.fmt.allocPrint(allocator, "https://plyr.fm/u/{s}/album/{s}", .{ moved.method, moved.value });
    var out: std.ArrayList(u8) = .empty;
    try out.print(allocator, "/xrpc/{s}.unspecced.{s}", .{ namespace, moved.method });
    var first = true;
    if (moved.param) |name| {
        try out.print(allocator, "?{s}=", .{name});
        try encode(allocator, &out, moved.value);
        first = false;
    }
    var pairs = query.Iterator.init(allocator, target);
    while (pairs.next() catch null) |pair| {
        for (moved.carry) |carry| {
            if (!std.mem.eql(u8, pair.name, carry.from) or pair.value.len == 0) continue;
            try out.print(allocator, "{s}{s}=", .{ if (first) "?" else "&", carry.to });
            try encode(allocator, &out, pair.value);
            first = false;
        }
    }
    return out.toOwnedSlice(allocator);
}

fn encode(allocator: std.mem.Allocator, out: *std.ArrayList(u8), value: []const u8) !void {
    const hex = "0123456789ABCDEF";
    for (value) |byte| {
        if (std.ascii.isAlphanumeric(byte) or byte == '-' or byte == '.' or byte == '_' or byte == '~' or byte == ':') {
            try out.append(allocator, byte);
        } else {
            try out.appendSlice(allocator, &.{ '%', hex[byte >> 4], hex[byte & 0x0f] });
        }
    }
}

pub fn handle(
    request: *Exchange,
    allocator: std.mem.Allocator,
    route: Route,
    store: ?*legacy_audio.PostgresLegacyAudioStore,
    track_collection: []const u8,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    if (route == .play) {
        var public = cors;
        public.public = true;
        return response.json(request, .gone, play_gone, request_id, public);
    }
    if (request.method != .GET and request.method != .HEAD) return response.apiError(request, .method_not_allowed, request_id, cors);
    const namespace = track_collection[0 .. std.mem.lastIndexOfScalar(u8, track_collection, '.') orelse track_collection.len];
    switch (route) {
        .play => unreachable,
        .moved => |moved| try response.redirectWithHeaders(request, try location(allocator, moved, namespace, request.target), request_id, public_headers),
        .track => |id| {
            const target = try std.fmt.allocPrint(allocator, "/xrpc/{s}.unspecced.getTrack?legacyId={s}", .{ namespace, id });
            try response.redirectWithHeaders(request, target, request_id, public_headers);
        },
        .audio => |file_id| {
            const source = store orelse return response.apiError(request, .service_unavailable, request_id, cors);
            const found = source.find(allocator, file_id) catch |err| switch (err) {
                error.OutOfMemory => return err,
                else => return response.apiError(request, .service_unavailable, request_id, cors),
            } orelse return response.apiError(request, .not_found, request_id, cors);
            switch (found) {
                .public => |url| try response.redirectWithHeaders(request, url, request_id, public_headers),
                // a legacy gate is owner-only on next and its audio never left legacy: hidden, like the track itself
                .gated => try response.apiError(request, .not_found, request_id, cors),
            }
        },
    }
}

test "old api paths that moved" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const cases = [_]struct { path: []const u8, target: []const u8, want: []const u8 }{
        .{ .path = "/users/flo.by/likes", .target = "/users/flo.by/likes?limit=5&offset=2", .want = "/xrpc/fm.plyr.unspecced.getActorLikes?actor=flo.by&limit=5" },
        .{ .path = "/health/freshness", .target = "/health/freshness", .want = "/xrpc/fm.plyr.unspecced.getIngestStatus" },
        .{ .path = "/tracks/by-uri", .target = "/tracks/by-uri?uri=at%3A%2F%2Fdid%3Aplc%3Aa%2Ffm.plyr.track%2F3k", .want = "/xrpc/fm.plyr.unspecced.getTrack?uri=at:%2F%2Fdid:plc:a%2Ffm.plyr.track%2F3k" },
        .{ .path = "/artists/by-handle/pyxorium.com", .target = "/artists/by-handle/pyxorium.com", .want = "/xrpc/fm.plyr.unspecced.getArtist?actor=pyxorium.com" },
        .{ .path = "/tracks/tags/lo-fi", .target = "/tracks/tags/lo-fi?limit=3", .want = "/xrpc/fm.plyr.unspecced.listTracks?tag=lo-fi&limit=3" },
        .{ .path = "/tracks/tags", .target = "/tracks/tags", .want = "/xrpc/fm.plyr.unspecced.getTags" },
        .{ .path = "/tracks/top", .target = "/tracks/top?limit=10", .want = "/xrpc/fm.plyr.unspecced.getTrackChart?limit=10" },
        .{ .path = "/search/", .target = "/search/?q=bufo%20song", .want = "/xrpc/fm.plyr.unspecced.search?q=bufo%20song" },
        .{ .path = "/tracks/", .target = "/tracks/?limit=20", .want = "/xrpc/fm.plyr.unspecced.listTracks?limit=20" },
        .{ .path = "/albums/pyxorium.com/some-album", .target = "/albums/pyxorium.com/some-album", .want = "https://plyr.fm/u/pyxorium.com/album/some-album" },
    };
    for (cases) |case| {
        const got = try location(a, match(case.path).?.moved, "fm.plyr", case.target);
        try std.testing.expectEqualStrings(case.want, got);
    }
    try std.testing.expectEqualStrings("1667", match("/tracks/1667/play").?.play);
    try std.testing.expect(match("/tracks/1667/likes") == null);
    try std.testing.expect(match("/users/flo.by") == null);
    try std.testing.expect(match("/albums/flo.by") == null);
    try std.testing.expect(match("/v1/tracks") == null);
    try std.testing.expect(match("/auth/me") == null);
}

test "production's audio and track paths" {
    try std.testing.expectEqualStrings("89d18ada205c48ad", match("/audio/89d18ada205c48ad").?.audio);
    try std.testing.expectEqualStrings("1667", match("/tracks/1667").?.track);
    try std.testing.expect(match("/tracks/").? == .moved);
    try std.testing.expect(match("/tracks/by-uri").? == .moved);
    try std.testing.expect(match("/audio/x/download") == null);
    try std.testing.expect(match("/audio/") == null);
    try std.testing.expect(match("/xrpc/fm.plyr.unspecced.getTrack") == null);
}
