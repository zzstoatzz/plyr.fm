const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const list_viewer_liked_tracks = @import("../internal/application/list_viewer_liked_tracks.zig");
const LikedTrackStore = @import("../internal/index/liked_track_store.zig").Store;
const response = @import("response.zig");

/// Likes are public records in the actor's repo, so the appview serves them
/// without a session: GET /v1/actors/{did}/likes.
pub fn listLikes(
    request: *Exchange,
    allocator: std.mem.Allocator,
    store: ?LikedTrackStore,
    actor_did: []const u8,
    track_collection: []const u8,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    switch (list_viewer_liked_tracks.execute(
        allocator,
        store,
        actor_did,
        track_collection,
        request.target,
    )) {
        .found => |value| {
            const encoded = try std.json.Stringify.valueAlloc(allocator, value, .{});
            try response.json(request, .ok, encoded, request_id, cors);
        },
        .invalid_request => try response.apiError(request, .invalid_request, request_id, cors),
        .corrupt_projection => try response.apiError(request, .internal_error, request_id, cors),
        .unavailable => try response.apiError(request, .service_unavailable, request_id, cors),
    }
}
