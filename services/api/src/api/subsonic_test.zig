//! `/rest/*` driven through the router with in-memory stores: the envelope,
//! the signed-out access rule on stream/download/getAlbum, and POSTed forms.

const std = @import("std");
const exchange_module = @import("exchange.zig");
const Exchange = exchange_module.Exchange;
const router = @import("router.zig");
const track = @import("../internal/domain/track.zig");
const playback = @import("../internal/domain/playback.zig");
const verified_list = @import("../internal/domain/verified_list.zig");
const track_id = @import("../internal/identity/track_id.zig");
const album_id = @import("../internal/identity/album_id.zig");
const TrackStore = @import("../internal/index/track_store.zig").TrackStore;
const PlaybackStore = @import("../internal/index/playback_store.zig").PlaybackStore;
const VerifiedListStore = @import("../internal/index/verified_list_store.zig");

const testing = std.testing;
const collection = "fm.plyr.track";
const open_uri = "at://did:plc:artist/fm.plyr.track/open";
const closed_uri = "at://did:plc:artist/fm.plyr.track/closed";
const album_uri = "at://did:plc:artist/fm.plyr.list/album";

const World = struct {
    open: track.Track,
    closed: track.Track,

    fn find(self: *World, uri: []const u8) ?track.Track {
        if (std.mem.eql(u8, uri, open_uri)) return self.open;
        if (std.mem.eql(u8, uri, closed_uri)) return self.closed;
        return null;
    }

    fn getTrack(context: *anyopaque, _: std.mem.Allocator, uri: []const u8) TrackStore.Error!?track.Track {
        const self: *World = @ptrCast(@alignCast(context));
        return self.find(uri);
    }

    fn getCandidate(context: *anyopaque, _: std.mem.Allocator, uri: []const u8) PlaybackStore.Error!?playback.Candidate {
        const self: *World = @ptrCast(@alignCast(context));
        _ = self.find(uri) orelse return null;
        return .{
            .record_uri = uri,
            .record_cid = "bafyrecord",
            .revision = "3mrev",
            .visibility = .public,
            .gate_type = null,
            .artifact = null,
            .verified_delivery = .{ .url = "https://audio.plyr.fm/open.mp3", .media_type = "audio/mpeg", .artifact_cid = "bafyblob", .source = .verified_delivery, .integrity = .verified_blob_cid },
            .authored_delivery = null,
        };
    }

    fn listByOwner(_: *anyopaque, _: std.mem.Allocator, _: VerifiedListStore.CollectionRequest) VerifiedListStore.VerifiedListStore.Error![]VerifiedListStore.CollectionItem {
        return &.{};
    }

    fn getList(context: *anyopaque, allocator: std.mem.Allocator, request: VerifiedListStore.DetailRequest) VerifiedListStore.VerifiedListStore.Error!?verified_list.Detail {
        const self: *World = @ptrCast(@alignCast(context));
        if (!std.mem.eql(u8, request.uri, album_uri)) return null;
        const members = try allocator.dupe(verified_list.Member, &.{
            .{ .position = 0, .subject = .{ .uri = open_uri, .cid = "a" }, .availability = .available, .track = self.open },
            .{ .position = 1, .subject = .{ .uri = closed_uri, .cid = "b" }, .availability = .available, .track = self.closed },
        });
        return .{
            .object = .album,
            .id = "alb_x",
            .record = .{ .uri = album_uri, .cid = "c", .collection = "fm.plyr.list", .rkey = "album" },
            .metadata = .{ .name = "an album", .created_at = "2026-12-01T00:00:00Z", .updated_at = null },
            .owner = .{ .did = "did:plc:artist", .profile = .{ .handle = "artist.example", .display_name = "Artist", .avatar_url = null } },
            .members = members,
            .metrics = .{ .member_count = 2, .available_count = 2, .total_plays = 9 },
            .sources = .{ .owner_profile = .mixed, .metrics = .derived, .account_availability = .verified_repo },
            .projection = .{ .commit_cid = "c", .commit_rev = "r", .indexed_at_us = 0 },
        };
    }
};

fn fixture(allocator: std.mem.Allocator, uri: []const u8, title: []const u8) !track.Track {
    const id_buffer = try allocator.alloc(u8, track_id.encodedLength(uri));
    return .{
        .id = try track_id.encode(id_buffer, uri),
        .record = .{ .uri = uri, .cid = "bafyrecord", .revision = "3mrev", .collection = collection, .rkey = "x" },
        .metadata = .{ .title = title, .description = null, .album = "an album", .duration_seconds = 61, .created_at = "2026-12-01T00:00:00Z" },
        .artist = .{ .did = "did:plc:artist", .profile = .{ .handle = "artist.example", .display_name = "Artist", .avatar_url = null } },
        .media = .{ .artifacts = &.{}, .origins = &.{} },
        .access = .{ .visibility = .public, .in_discovery = true, .gate = null, .space_uri = null, .download_policy = "open" },
        .moderation = .{ .self_labels = &.{}, .operator_labels = &.{}, .override = null },
        .metrics = .{ .play_count = 3 },
        .projection = undefined,
    };
}

const Harness = struct {
    arena: std.heap.ArenaAllocator,
    world: World,

    fn init() !*Harness {
        const self = try testing.allocator.create(Harness);
        self.arena = std.heap.ArenaAllocator.init(testing.allocator);
        const a = self.arena.allocator();
        var closed = try fixture(a, closed_uri, "closed");
        closed.access.space_uri = "at://did:plc:artist/space/fm.plyr.audio/supporters";
        self.world = .{ .open = try fixture(a, open_uri, "open"), .closed = closed };
        return self;
    }

    fn deinit(self: *Harness) void {
        self.arena.deinit();
        testing.allocator.destroy(self);
    }

    fn app(self: *Harness) router.App {
        return .{
            .io = testing.io,
            .track_store = .{ .context = &self.world, .get_by_uri_fn = World.getTrack, .list_public_fn = undefined, .ready_fn = undefined },
            .playback_store = .{ .context = &self.world, .get_by_uri_fn = World.getCandidate },
            .verified_list_store = .{ .context = &self.world, .list_by_owner_fn = World.listByOwner, .get_by_uri_fn = World.getList },
            .artist_store = null,
            .artist_metric_store = null,
            .search_store = null,
            .play_metric_store = null,
            .track_collection = collection,
            .list_collection = "fm.plyr.list",
            .profile_collection = "fm.plyr.actor.profile",
            .like_collection = "fm.plyr.like",
            .cors = .{ .allowed_origins = "https://plyr.fm" },
        };
    }

    fn call(self: *Harness, method: exchange_module.Method, target: []const u8, headers: []const exchange_module.Header, body: []const u8) !exchange_module.Response {
        const a = self.arena.allocator();
        var exchange = Exchange.initTest(a, method, target, headers, body);
        try router.handle(&exchange, a, self.app(), "req_subsonic");
        return exchange.response.?;
    }

    fn id(self: *Harness, uri: []const u8) ![]const u8 {
        return (self.world.find(uri) orelse unreachable).id;
    }
};

fn header(value: exchange_module.Response, name: []const u8) ?[]const u8 {
    for (value.headers) |h| if (std.ascii.eqlIgnoreCase(h.name, name)) return h.value;
    return null;
}

fn contains(haystack: []const u8, needle: []const u8) bool {
    return std.mem.indexOf(u8, haystack, needle) != null;
}

test "subsonic ping answers any credentials with an ok envelope any origin can read" {
    const h = try Harness.init();
    defer h.deinit();
    const reply = try h.call(.GET, "/rest/ping.view?u=someone&p=enc:6869&v=1.16.1&c=test&f=json", &.{}, "");
    try testing.expectEqual(std.http.Status.ok, reply.status);
    try testing.expect(contains(reply.body, "\"status\":\"ok\""));
    try testing.expectEqualStrings("*", header(reply, "access-control-allow-origin").?);
    const xml = try h.call(.GET, "/rest/ping", &.{}, "");
    try testing.expect(std.mem.startsWith(u8, header(xml, "content-type").?, "text/xml"));
}

test "subsonic unknown methods fail inside the envelope, not with a 404" {
    const h = try Harness.init();
    defer h.deinit();
    const reply = try h.call(.GET, "/rest/getPodcasts.view?f=json", &.{}, "");
    try testing.expectEqual(std.http.Status.ok, reply.status);
    try testing.expect(contains(reply.body, "\"code\":0,\"message\":\"getPodcasts is not implemented\""));
}

test "subsonic stream redirects public audio and refuses space tracks" {
    const h = try Harness.init();
    defer h.deinit();
    const a = h.arena.allocator();
    const open = try h.call(.GET, try std.fmt.allocPrint(a, "/rest/stream.view?id={s}", .{try h.id(open_uri)}), &.{}, "");
    try testing.expectEqual(std.http.Status.see_other, open.status);
    try testing.expectEqualStrings("https://audio.plyr.fm/open.mp3", header(open, "location").?);
    const closed = try h.call(.GET, try std.fmt.allocPrint(a, "/rest/stream.view?f=json&id={s}", .{try h.id(closed_uri)}), &.{}, "");
    try testing.expectEqual(std.http.Status.ok, closed.status);
    try testing.expect(contains(closed.body, "\"code\":70"));
}

test "subsonic download follows the artist's download setting" {
    const h = try Harness.init();
    defer h.deinit();
    const a = h.arena.allocator();
    const target = try std.fmt.allocPrint(a, "/rest/download?f=json&id={s}", .{try h.id(open_uri)});
    try testing.expectEqual(std.http.Status.see_other, (try h.call(.GET, target, &.{}, "")).status);
    h.world.open.access.download_policy = "supporters";
    const refused = try h.call(.GET, target, &.{}, "");
    try testing.expect(contains(refused.body, "\"code\":50"));
}

test "subsonic reads a POSTed form like a query" {
    const h = try Harness.init();
    defer h.deinit();
    const a = h.arena.allocator();
    const body = try std.fmt.allocPrint(a, "u=x&t=abc&s=def&f=json&id={s}", .{try h.id(open_uri)});
    const reply = try h.call(.POST, "/rest/getSong.view", &.{.{ .name = "content-type", .value = "application/x-www-form-urlencoded" }}, body);
    try testing.expect(contains(reply.body, "\"title\":\"open\""));
    try testing.expect(contains(reply.body, "\"suffix\"") == false);
}

test "subsonic albums list only what a signed-out listener can play" {
    const h = try Harness.init();
    defer h.deinit();
    const a = h.arena.allocator();
    const id_buffer = try a.alloc(u8, album_id.encodedLength(album_uri));
    const id = try album_id.encode(id_buffer, album_uri);
    const reply = try h.call(.GET, try std.fmt.allocPrint(a, "/rest/getAlbum.view?f=json&id={s}", .{id}), &.{}, "");
    try testing.expect(contains(reply.body, "\"songCount\":1,\"duration\":61"));
    try testing.expect(contains(reply.body, "\"title\":\"open\""));
    try testing.expect(!contains(reply.body, "\"title\":\"closed\""));
    try testing.expect(contains(reply.body, try std.fmt.allocPrint(a, "\"albumId\":\"{s}\"", .{id})));
}

test "navidrome sign-in answers with the given username" {
    const h = try Harness.init();
    defer h.deinit();
    const reply = try h.call(.POST, "/auth/login", &.{.{ .name = "content-type", .value = "application/json" }}, "{\"username\":\"nate.example\",\"password\":\"anything\"}");
    try testing.expectEqual(std.http.Status.ok, reply.status);
    try testing.expect(contains(reply.body, "\"id\":\"nate.example\""));
}
