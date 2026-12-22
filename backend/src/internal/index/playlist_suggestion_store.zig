const std = @import("std");
const domain = @import("../domain/playlist_suggestions.zig");

pub const Request = struct {
    track_collection: []const u8,
    list_collection: []const u8,
    profile_collection: []const u8,
    like_collection: []const u8,
    /// Tracks already in the playlist, or empty before its first one.
    seeds: []const []const u8,
    exclude: []const []const u8,
    /// The words of the playlist's name worth looking up.
    words: []const []const u8,
    /// Whose playlist it is; their own playlists are no news to them.
    viewer: ?[]const u8,
    limit: usize,
};

pub const PlaylistSuggestionStore = struct {
    context: *anyopaque,
    list_fn: *const fn (*anyopaque, std.mem.Allocator, Request) Error![]domain.Suggestion,

    pub const Error = error{ IndexUnavailable, CorruptProjection, OutOfMemory };

    pub fn list(self: PlaylistSuggestionStore, allocator: std.mem.Allocator, request: Request) Error![]domain.Suggestion {
        return self.list_fn(self.context, allocator, request);
    }
};
