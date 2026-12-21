const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const get_artist = @import("../internal/application/get_artist.zig");
const get_artist_metrics = @import("../internal/application/get_artist_metrics.zig");
const ArtistStore = @import("../internal/index/artist_store.zig").ArtistStore;
const ArtistMetricStore = @import("../internal/metrics/artist_metric_store.zig").ArtistMetricStore;
const response = @import("response.zig");
const providers = @import("../internal/space/providers.zig");

pub fn get(
    request: *Exchange,
    allocator: std.mem.Allocator,
    store: ?ArtistStore,
    cors: response.CorsPolicy,
    identifier: []const u8,
    request_id: []const u8,
) !void {
    switch (get_artist.execute(allocator, store, identifier)) {
        .found => |found| {
            var value = found;
            // a bad config offers no stores rather than failing the artist read
            if (providers.Config.fromEnv(allocator)) |config| {
                value.store_providers = try providers.openTo(allocator, &providers.builtin, config, value.did);
            } else |_| {}
            const body = try std.json.Stringify.valueAlloc(allocator, value, .{});
            try response.json(request, .ok, body, request_id, cors);
        },
        .invalid_identifier => try response.apiError(request, .invalid_request, request_id, cors),
        .not_found => try response.apiError(request, .not_found, request_id, cors),
        .internal_error => try response.apiError(request, .internal_error, request_id, cors),
        .unavailable => try response.apiError(request, .service_unavailable, request_id, cors),
    }
}

pub fn getMetrics(
    request: *Exchange,
    allocator: std.mem.Allocator,
    artist_store: ?ArtistStore,
    metric_store: ?ArtistMetricStore,
    track_collection: []const u8,
    cors: response.CorsPolicy,
    identifier: []const u8,
    request_id: []const u8,
) !void {
    switch (get_artist_metrics.execute(
        allocator,
        artist_store,
        metric_store,
        track_collection,
        identifier,
    )) {
        .found => |value| {
            const body = try std.json.Stringify.valueAlloc(allocator, value, .{});
            try response.json(request, .ok, body, request_id, cors);
        },
        .invalid_identifier => try response.apiError(request, .invalid_request, request_id, cors),
        .not_found => try response.apiError(request, .not_found, request_id, cors),
        .internal_error => try response.apiError(request, .internal_error, request_id, cors),
        .unavailable => try response.apiError(request, .service_unavailable, request_id, cors),
    }
}

test "v1 artist JSON preserves compatible fields and exposes their provenance" {
    const domain = @import("../internal/domain/artist.zig");
    const value: domain.Artist = .{
        .did = "did:plc:artist",
        .handle = "artist.example",
        .display_name = "Artist",
        .bio = "sound maker",
        .avatar_url = null,
        .show_liked_on_profile = true,
        .support_url = "https://artist.example/support",
        .created_at = "2026-08-08T12:00:00.000000Z",
        .updated_at = "2026-08-08T13:00:00.000000Z",
        .record = .{
            .uri = "at://did:plc:artist/fm.plyr.dev.actor.profile/self",
            .cid = "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            .revision = "3jqfcqzm3fo2j",
            .collection = "fm.plyr.dev.actor.profile",
            .rkey = "self",
        },
        .sources = .{
            .did = .verified_repo,
            .handle = .legacy_projection,
            .display_name = .legacy_local,
            .profile = .verified_repo,
            .public_preferences = .legacy_local,
            .account_availability = .verified_repo,
        },
        .projection = .{
            .indexed_at = "2026-08-08T13:00:00.000000Z",
            .verification = .verified_repo,
        },
    };

    const json = try std.json.Stringify.valueAlloc(std.testing.allocator, value, .{});
    defer std.testing.allocator.free(json);
    const parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, json, .{});
    defer parsed.deinit();
    const root = parsed.value.object;
    try std.testing.expectEqualStrings("artist", root.get("object").?.string);
    try std.testing.expectEqualStrings("did:plc:artist", root.get("did").?.string);
    try std.testing.expectEqualStrings("Artist", root.get("display_name").?.string);
    try std.testing.expect(root.get("show_liked_on_profile").?.bool);
    try std.testing.expect(root.get("record") != null);
    try std.testing.expect(root.get("sources") != null);
    try std.testing.expect(root.get("projection") != null);
    try std.testing.expect(root.get("pds_url") == null);
}

test "artist metric JSON uses opaque track identity and explicit sources" {
    const domain = @import("../internal/domain/artist_metrics.zig");
    const value: domain.ArtistMetrics = .{
        .artist_did = "did:plc:artist",
        .totals = .{ .plays = 42, .tracks = 2, .duration_seconds = 300 },
        .top_track = .{
            .id = "trk_opaque",
            .record = .{
                .uri = "at://did:plc:artist/fm.plyr.dev.track/one",
                .cid = "bafyrecord",
            },
            .title = "One",
            .play_count = 30,
        },
    };
    const json = try std.json.Stringify.valueAlloc(std.testing.allocator, value, .{});
    defer std.testing.allocator.free(json);
    const parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, json, .{});
    defer parsed.deinit();
    const root = parsed.value.object;
    try std.testing.expectEqualStrings("artist_metrics", root.get("object").?.string);
    try std.testing.expectEqualStrings("trk_opaque", root.get("top_track").?.object.get("id").?.string);
    try std.testing.expectEqualStrings(
        "application_metrics",
        root.get("sources").?.object.get("plays").?.string,
    );
}

pub fn resolve(request: *Exchange, allocator: std.mem.Allocator, store: ?ArtistStore, collection: []const u8, cors: response.CorsPolicy, request_id: []const u8) !void {
    const response_cors = try response.captureCors(request, allocator, cors);
    const application = @import("../internal/application/resolve_artists.zig");
    const body = request.readBody(64 * 1024) catch {
        try response.apiError(request, .invalid_request, request_id, response_cors);
        return;
    };
    const parsed = std.json.parseFromSliceLeaky(struct { dids: []const []const u8 }, allocator, body, .{ .ignore_unknown_fields = false }) catch {
        try response.apiError(request, .invalid_request, request_id, response_cors);
        return;
    };
    switch (application.execute(allocator, store, collection, parsed.dids)) {
        .found => |value| try response.json(request, .ok, try std.json.Stringify.valueAlloc(allocator, value, .{}), request_id, response_cors),
        .invalid_request => try response.apiError(request, .invalid_request, request_id, response_cors),
        .unavailable => try response.apiError(request, .service_unavailable, request_id, response_cors),
        .internal_error => try response.apiError(request, .internal_error, request_id, response_cors),
    }
}
