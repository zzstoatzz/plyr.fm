const std = @import("std");
const zat = @import("zat");
const domain = @import("../domain/playlist_suggestions.zig");
const query = @import("../http/query.zig");
const appendUri = @import("list_track_suggestions.zig").appendUri;
const PlaylistSuggestionStore = @import("../index/playlist_suggestion_store.zig").PlaylistSuggestionStore;

pub const default_limit: usize = 12;
pub const max_limit: usize = 24;
pub const max_seeds: usize = 20;
/// Bounded by the request line, not the playlist: a client drops repeats itself past this.
pub const max_exclude: usize = 60;
const max_name_bytes: usize = 512;
const max_words: usize = 6;

pub const Options = struct {
    limit: usize = default_limit,
    seeds: []const []const u8 = &.{},
    exclude: []const []const u8 = &.{},
    words: []const []const u8 = &.{},
    viewer: ?[]const u8 = null,
};

pub const Result = union(enum) {
    found: domain.Suggestions,
    invalid_request,
    internal_error,
    unavailable,
};

pub const Collections = struct {
    track: []const u8,
    list: []const u8,
    profile: []const u8,
    like: []const u8,
};

pub fn execute(allocator: std.mem.Allocator, store: ?PlaylistSuggestionStore, collections: Collections, target: []const u8) Result {
    const options = parseOptions(allocator, target) catch |err| return switch (err) {
        error.OutOfMemory => .unavailable,
        else => .invalid_request,
    };
    const configured_store = store orelse return .unavailable;
    // a name of nothing but filler leads nowhere
    if (options.seeds.len == 0 and options.words.len == 0) return .{ .found = .{ .data = &.{} } };
    const found = configured_store.list(allocator, .{
        .track_collection = collections.track,
        .list_collection = collections.list,
        .profile_collection = collections.profile,
        .like_collection = collections.like,
        .seeds = options.seeds,
        .exclude = options.exclude,
        .words = options.words,
        .viewer = options.viewer,
        .limit = options.limit,
    }) catch |err| return switch (err) {
        error.CorruptProjection => .internal_error,
        error.IndexUnavailable, error.OutOfMemory => .unavailable,
    };
    if (found.len > options.limit) return .internal_error;
    return .{ .found = .{ .data = found } };
}

fn parseOptions(allocator: std.mem.Allocator, target: []const u8) !Options {
    var options: Options = .{};
    var saw_limit = false;
    var name: ?[]const u8 = null;
    var seeds: std.ArrayList([]const u8) = .empty;
    var exclude: std.ArrayList([]const u8) = .empty;
    var pairs = query.Iterator.init(allocator, target);
    while (try pairs.next()) |pair| {
        if (std.mem.eql(u8, pair.name, "limit")) {
            if (saw_limit or pair.value.len == 0) return error.InvalidQuery;
            saw_limit = true;
            options.limit = query.parseDecimal(usize, pair.value) catch return error.InvalidQuery;
            if (options.limit < 1 or options.limit > max_limit) return error.InvalidQuery;
        } else if (std.mem.eql(u8, pair.name, "seed")) {
            try appendUri(allocator, &seeds, pair.value, max_seeds);
        } else if (std.mem.eql(u8, pair.name, "exclude")) {
            try appendUri(allocator, &exclude, pair.value, max_exclude);
        } else if (std.mem.eql(u8, pair.name, "name")) {
            if (name != null or pair.value.len > max_name_bytes or !std.unicode.utf8ValidateSlice(pair.value)) return error.InvalidQuery;
            name = pair.value;
        } else if (std.mem.eql(u8, pair.name, "viewer")) {
            if (options.viewer != null or zat.Did.parse(pair.value) == null) return error.InvalidQuery;
            options.viewer = pair.value;
        } else return error.InvalidQuery;
    }
    if (seeds.items.len == 0 and name == null) return error.InvalidQuery;
    options.seeds = seeds.items;
    options.exclude = exclude.items;
    options.words = try nameWords(allocator, name orelse "");
    return options;
}

/// Words so common in playlist names that matching on them says nothing.
const filler = std.StaticStringMap(void).initComptime(.{
    .{"the"},   .{"and"},   .{"for"},   .{"with"},   .{"from"},     .{"mix"},       .{"mixes"},     .{"music"},
    .{"song"},  .{"songs"}, .{"track"}, .{"tracks"}, .{"playlist"}, .{"playlists"}, .{"new"},       .{"late"},
    .{"night"}, .{"day"},   .{"test"},  .{"good"},   .{"best"},     .{"favs"},      .{"favorites"}, .{"untitled"},
});

/// The words of a name worth looking up, lowercased. Hyphens and apostrophes
/// join, so "lo-fi" looks up "lofi".
fn nameWords(allocator: std.mem.Allocator, name: []const u8) ![]const []const u8 {
    var words: std.ArrayList([]const u8) = .empty;
    var word: std.ArrayList(u8) = .empty;
    for (0..name.len + 1) |index| {
        const byte = if (index < name.len) name[index] else ' ';
        if (byte == '-' or byte == '\'') continue;
        if (std.ascii.isAlphanumeric(byte) or byte >= 0x80) {
            try word.append(allocator, std.ascii.toLower(byte));
            continue;
        }
        const done = try word.toOwnedSlice(allocator);
        if (done.len < 3 or filler.has(done) or words.items.len == max_words) continue;
        for (words.items) |existing| {
            if (std.mem.eql(u8, existing, done)) break;
        } else try words.append(allocator, done);
    }
    return words.items;
}

test "a playlist suggestion query needs a seed or a name" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const uri = "at://did:plc:a/fm.plyr.track/1";
    const parsed = try parseOptions(a, "/xrpc?seed=" ++ uri ++ "&name=winter%20biking&viewer=did:plc:abc&limit=5");
    try std.testing.expectEqual(@as(usize, 1), parsed.seeds.len);
    try std.testing.expectEqual(@as(usize, 2), parsed.words.len);
    try std.testing.expectEqualStrings("did:plc:abc", parsed.viewer.?);
    try std.testing.expectEqual(@as(usize, 0), (try parseOptions(a, "/xrpc?name=")).words.len);
    for ([_][]const u8{
        "/xrpc",                "/xrpc?limit=3",         "/xrpc?name=a&name=b",  "/xrpc?name=a&viewer=nate",
        "/xrpc?seed=https://x", "/xrpc?name=a&limit=25", "/xrpc?name=a&other=1",
    }) |bad| try std.testing.expectError(error.InvalidQuery, parseOptions(a, bad));
}

test "name words are lowercase, joined over hyphens, and free of filler" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const words = try nameWords(arena.allocator(), "The Late-Night Lo-Fi mix, lofi & Été's %_");
    const expected = [_][]const u8{ "latenight", "lofi", "Étés" };
    try std.testing.expectEqual(expected.len, words.len);
    for (expected, words) |want, got| try std.testing.expectEqualStrings(want, got);
}
