const track = @import("track.zig");

/// Tracks to add to a playlist, best first, each with why it is here.
pub const Suggestions = struct {
    object: []const u8 = "playlist_suggestions",
    data: []Suggestion,
};

pub const Suggestion = struct {
    track: track.Track,
    reason: Reason,
    /// Accounts that like the track, so a client can name one its viewer knows.
    liked_by: []const []const u8,
};

pub const Kind = enum {
    /// in someone's playlist, beside `track` when that is set
    list,
    /// sounds like `track`
    sound,
    /// liked by the people who like `track`
    liked,
    /// has a tag the playlist's name mentions
    tag,
    /// its title mentions the playlist's name
    title,
};

pub const Reason = struct {
    kind: Kind,
    list: ?List = null,
    track: ?Titled = null,
    tag: ?[]const u8 = null,
};

pub const Titled = struct { uri: []const u8, title: []const u8 };

pub const List = struct {
    uri: []const u8,
    name: []const u8,
    owner: struct {
        did: []const u8,
        handle: ?[]const u8,
        display_name: ?[]const u8,
        avatar_url: ?[]const u8,
    },
};
