const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const list_track_suggestions = @import("../internal/application/list_track_suggestions.zig");
const TrackSuggestionStore = @import("../internal/index/track_suggestion_store.zig").TrackSuggestionStore;
const list_playlist_suggestions = @import("../internal/application/list_playlist_suggestions.zig");
const PlaylistSuggestionStore = @import("../internal/index/playlist_suggestion_store.zig").PlaylistSuggestionStore;
const TrackStore = @import("../internal/index/track_store.zig").TrackStore;
const response = @import("response.zig");
const public_lists = @import("public_lists.zig");

pub fn tracks(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    copies: ?*public_lists.Copies,
    store: ?TrackSuggestionStore,
    track_store: ?TrackStore,
    collections: list_track_suggestions.Collections,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    try public_lists.answer(.suggestions, request, allocator, io, copies, Suggestions{
        .store = store,
        .named_tracks = .{ .store = track_store, .collection = collections.track },
        .collections = collections,
    }, cors, request_id);
}

const Suggestions = struct {
    store: ?TrackSuggestionStore,
    named_tracks: public_lists.NamedTracks,
    collections: list_track_suggestions.Collections,

    pub fn read(self: Suggestions, allocator: std.mem.Allocator, target: []const u8) list_track_suggestions.Result {
        return list_track_suggestions.execute(allocator, self.store, self.collections, target);
    }
};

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
