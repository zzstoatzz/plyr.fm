const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const list_track_suggestions = @import("../internal/application/list_track_suggestions.zig");
const TrackSuggestionStore = @import("../internal/index/track_suggestion_store.zig").TrackSuggestionStore;
const list_playlist_suggestions = @import("../internal/application/list_playlist_suggestions.zig");
const PlaylistSuggestionStore = @import("../internal/index/playlist_suggestion_store.zig").PlaylistSuggestionStore;
const response = @import("response.zig");

pub fn tracks(
    request: *Exchange,
    allocator: std.mem.Allocator,
    store: ?TrackSuggestionStore,
    collections: list_track_suggestions.Collections,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    switch (list_track_suggestions.execute(allocator, store, collections, request.target)) {
        .found => |value| {
            const body = try std.json.Stringify.valueAlloc(allocator, value, .{});
            try response.json(request, .ok, body, request_id, cors);
        },
        .invalid_request => try response.apiError(request, .invalid_request, request_id, cors),
        .internal_error => try response.apiError(request, .internal_error, request_id, cors),
        .unavailable => try response.apiError(request, .service_unavailable, request_id, cors),
    }
}

/// Tracks to add to a playlist, from what is in it, what it is called, or both.
pub fn forPlaylist(
    request: *Exchange,
    allocator: std.mem.Allocator,
    store: ?PlaylistSuggestionStore,
    collections: list_playlist_suggestions.Collections,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    switch (list_playlist_suggestions.execute(allocator, store, collections, request.target)) {
        .found => |value| {
            const body = try std.json.Stringify.valueAlloc(allocator, value, .{});
            try response.json(request, .ok, body, request_id, cors);
        },
        .invalid_request => try response.apiError(request, .invalid_request, request_id, cors),
        .internal_error => try response.apiError(request, .internal_error, request_id, cors),
        .unavailable => try response.apiError(request, .service_unavailable, request_id, cors),
    }
}
