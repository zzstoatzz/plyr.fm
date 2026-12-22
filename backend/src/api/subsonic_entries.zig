//! plyr.fm's read models as Subsonic entries. IDs are the API's own opaque
//! IDs (`trk_`, `alb_`, `pls_`) and artist DIDs, so every entry round-trips
//! through the other methods and through `getCoverArt`.

const std = @import("std");
const protocol = @import("../internal/subsonic/protocol.zig");
const track = @import("../internal/domain/track.zig");
const verified_list = @import("../internal/domain/verified_list.zig");
const search = @import("../internal/domain/search.zig");
const catalog = @import("../internal/application/subsonic_catalog.zig");

const Attr = protocol.Attr;
const Element = protocol.Element;
const Allocator = std.mem.Allocator;

const AttrList = struct {
    items: std.ArrayList(Attr) = .empty,
    allocator: Allocator,

    fn text(self: *AttrList, name: []const u8, value: ?[]const u8) !void {
        if (value) |v| try self.items.append(self.allocator, .{ .name = name, .value = .{ .string = v } });
    }
    fn int(self: *AttrList, name: []const u8, value: ?i64) !void {
        if (value) |v| try self.items.append(self.allocator, .{ .name = name, .value = .{ .int = v } });
    }
    fn flag(self: *AttrList, name: []const u8, value: bool) !void {
        try self.items.append(self.allocator, .{ .name = name, .value = .{ .boolean = value } });
    }
    fn done(self: *AttrList) ![]const Attr {
        return self.items.toOwnedSlice(self.allocator);
    }
};

const suffixes = [_]struct { media_type: []const u8, suffix: []const u8 }{
    .{ .media_type = "audio/mpeg", .suffix = "mp3" },
    .{ .media_type = "audio/mp4", .suffix = "m4a" },
    .{ .media_type = "audio/x-m4a", .suffix = "m4a" },
    .{ .media_type = "audio/aac", .suffix = "aac" },
    .{ .media_type = "audio/flac", .suffix = "flac" },
    .{ .media_type = "audio/x-flac", .suffix = "flac" },
    .{ .media_type = "audio/wav", .suffix = "wav" },
    .{ .media_type = "audio/x-wav", .suffix = "wav" },
    .{ .media_type = "audio/ogg", .suffix = "ogg" },
    .{ .media_type = "audio/opus", .suffix = "opus" },
    .{ .media_type = "audio/aiff", .suffix = "aiff" },
};

/// Records uploaded by the legacy app carry a bare file type ("mp3") where a
/// MIME type belongs; clients expect `contentType` to be MIME.
fn normalize(media_type: []const u8) ?[]const u8 {
    if (std.mem.indexOfScalar(u8, media_type, '/') != null) return media_type;
    for (suffixes) |entry| if (std.ascii.eqlIgnoreCase(entry.suffix, media_type)) return entry.media_type;
    return null;
}

fn suffixFor(media_type: []const u8) ?[]const u8 {
    for (suffixes) |entry| if (std.ascii.eqlIgnoreCase(entry.media_type, media_type)) return entry.suffix;
    return null;
}

/// what a streaming client receives: the delivery copy's type when known
fn mediaType(value: track.Track) ?[]const u8 {
    if (value.media.origins.len > 0) return value.media.origins[0].media_type;
    if (value.media.artifacts.len > 0) return value.media.artifacts[0].media_type;
    return null;
}

/// The account's name today. The name saved on the record is a copy from upload
/// day, so it only stands in when the account has none, which the index stores
/// as its handle or DID.
pub fn artistName(value: track.Track) []const u8 {
    const profile = value.artist.profile;
    if (profile.display_name.len > 0 and !std.ascii.eqlIgnoreCase(profile.display_name, profile.handle) and
        !std.mem.eql(u8, profile.display_name, value.artist.did)) return profile.display_name;
    if (value.metadata.artist_name) |name| if (name.len > 0) return name;
    return profile.handle;
}

/// A song (Subsonic `Child`). Offline-first clients (Amperfy) file songs under
/// albums by `albumId`, so an album's own listing passes its ID.
pub fn song(allocator: Allocator, value: track.Track, album_id: ?[]const u8) !Element {
    var attrs: AttrList = .{ .allocator = allocator };
    try attrs.text("id", value.id);
    try attrs.text("parent", album_id);
    try attrs.text("albumId", album_id);
    try attrs.flag("isDir", false);
    try attrs.text("type", "music");
    try attrs.text("mediaType", "song");
    try attrs.text("title", value.metadata.title);
    try attrs.text("artist", artistName(value));
    try attrs.text("artistId", value.artist.did);
    try attrs.text("album", value.metadata.album);
    try attrs.int("duration", value.metadata.duration_seconds);
    try attrs.int("playCount", value.metrics.play_count);
    try attrs.text("created", value.metadata.created_at);
    if (mediaType(value)) |raw| if (normalize(raw)) |media_type| {
        try attrs.text("contentType", media_type);
        try attrs.text("suffix", suffixFor(media_type));
    };
    if (value.media.artwork != null) try attrs.text("coverArt", value.id);
    return .{ .attrs = try attrs.done() };
}

pub fn songs(allocator: Allocator, values: []const track.Track, album_id: ?[]const u8) ![]const Element {
    const out = try allocator.alloc(Element, values.len);
    for (values, out) |value, *element| element.* = try song(allocator, value, album_id);
    return out;
}

fn ownerName(owner: verified_list.Owner) []const u8 {
    const profile = owner.profile orelse return owner.did;
    return if (profile.display_name.len > 0) profile.display_name else profile.handle;
}

/// An album (`AlbumID3`). `songs_of` is the album's listenable tracks when
/// known, which fixes its count and duration; a list summary has only counts.
pub fn album(allocator: Allocator, summary: anytype, songs_of: ?[]const track.Track) !Element {
    var attrs: AttrList = .{ .allocator = allocator };
    const name = summary.metadata.name orelse "untitled";
    try attrs.text("id", summary.id);
    try attrs.text("name", name);
    try attrs.text("title", name);
    try attrs.text("album", name);
    try attrs.flag("isDir", true);
    try attrs.text("artist", ownerName(summary.owner));
    try attrs.text("artistId", summary.owner.did);
    try attrs.text("created", summary.metadata.created_at);
    try attrs.int("playCount", summary.metrics.total_plays);
    if (songs_of) |values| {
        var duration: i64 = 0;
        for (values) |value| duration += value.metadata.duration_seconds orelse 0;
        try attrs.int("songCount", @intCast(values.len));
        try attrs.int("duration", duration);
    } else {
        try attrs.int("songCount", @intCast(summary.metrics.available_count));
        try attrs.int("duration", 0);
    }
    if (summary.media.artwork != null) try attrs.text("coverArt", summary.id);
    return .{ .attrs = try attrs.done() };
}

pub fn albums(allocator: Allocator, values: []const verified_list.Summary) ![]const Element {
    const out = try allocator.alloc(Element, values.len);
    for (values, out) |value, *element| element.* = try album(allocator, value, null);
    return out;
}

pub fn playlist(allocator: Allocator, summary: anytype, songs_of: ?[]const track.Track) !Element {
    var attrs: AttrList = .{ .allocator = allocator };
    try attrs.text("id", summary.id);
    try attrs.text("name", summary.metadata.name orelse "untitled");
    try attrs.text("owner", if (summary.owner.profile) |p| p.handle else summary.owner.did);
    try attrs.flag("public", true);
    try attrs.text("created", summary.metadata.created_at);
    try attrs.text("changed", summary.metadata.updated_at orelse summary.metadata.created_at);
    if (songs_of) |values| {
        var duration: i64 = 0;
        for (values) |value| duration += value.metadata.duration_seconds orelse 0;
        try attrs.int("songCount", @intCast(values.len));
        try attrs.int("duration", duration);
    } else {
        try attrs.int("songCount", @intCast(summary.metrics.available_count));
        try attrs.int("duration", 0);
    }
    if (summary.media.artwork != null) try attrs.text("coverArt", summary.id);
    return .{ .attrs = try attrs.done() };
}

pub fn artist(allocator: Allocator, entry: catalog.ArtistEntry) !Element {
    var attrs: AttrList = .{ .allocator = allocator };
    try attrs.text("id", entry.did);
    try attrs.text("name", entry.name);
    try attrs.int("albumCount", @intCast(entry.album_count));
    try attrs.text("coverArt", if (entry.avatar_url != null) entry.did else null);
    try attrs.text("artistImageUrl", entry.avatar_url);
    return .{ .attrs = try attrs.done() };
}

/// The artist index (`getArtists`, `getIndexes`): artists grouped by the
/// first letter of their name, `#` for anything else.
pub fn index(allocator: Allocator, entries: []const catalog.ArtistEntry) ![]const Element {
    var groups: std.ArrayList(Element) = .empty;
    var start: usize = 0;
    while (start < entries.len) {
        const letter = initial(entries[start].name);
        var end = start + 1;
        while (end < entries.len and initial(entries[end].name) == letter) end += 1;
        const members = try allocator.alloc(Element, end - start);
        for (entries[start..end], members) |entry, *element| element.* = try artist(allocator, entry);
        const name = try allocator.alloc(u8, 1);
        name[0] = letter;
        const attrs = try allocator.dupe(Attr, &.{.{ .name = "name", .value = .{ .string = name } }});
        const children = try allocator.dupe(protocol.Child, &.{.{ .name = "artist", .items = members, .list = true }});
        try groups.append(allocator, .{ .attrs = attrs, .children = children });
        start = end;
    }
    return groups.toOwnedSlice(allocator);
}

fn initial(name: []const u8) u8 {
    if (name.len == 0 or !std.ascii.isAlphabetic(name[0])) return '#';
    return std.ascii.toUpper(name[0]);
}

pub fn searchAlbum(allocator: Allocator, hit: search.Hit) !Element {
    var attrs: AttrList = .{ .allocator = allocator };
    try attrs.text("id", hit.id);
    try attrs.text("name", hit.title);
    try attrs.text("title", hit.title);
    try attrs.flag("isDir", true);
    try attrs.text("artist", if (hit.owner.display_name.len > 0) hit.owner.display_name else hit.owner.handle);
    try attrs.text("artistId", hit.owner.did);
    try attrs.int("songCount", if (hit.metrics.member_count) |n| @intCast(n) else 0);
    try attrs.int("duration", 0);
    try attrs.text("coverArt", if (hit.image_url != null) hit.id else null);
    return .{ .attrs = try attrs.done() };
}

pub fn searchArtist(allocator: Allocator, hit: search.Hit) !Element {
    var attrs: AttrList = .{ .allocator = allocator };
    try attrs.text("id", hit.owner.did);
    try attrs.text("name", if (hit.owner.display_name.len > 0) hit.owner.display_name else hit.owner.handle);
    try attrs.int("albumCount", 0);
    try attrs.text("coverArt", if (hit.image_url != null) hit.owner.did else null);
    try attrs.text("artistImageUrl", hit.image_url);
    return .{ .attrs = try attrs.done() };
}

const testing = std.testing;

test "the artist index groups by initial" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const groups = try index(arena.allocator(), &.{
        .{ .did = "did:plc:1", .name = "9 lives", .album_count = 1, .avatar_url = null },
        .{ .did = "did:plc:2", .name = "abby", .album_count = 2, .avatar_url = "https://x/a.jpg" },
        .{ .did = "did:plc:3", .name = "Avi", .album_count = 1, .avatar_url = null },
        .{ .did = "did:plc:4", .name = "zed", .album_count = 1, .avatar_url = null },
    });
    try testing.expectEqual(@as(usize, 3), groups.len);
    try testing.expectEqualStrings("#", groups[0].attrs[0].value.string);
    try testing.expectEqualStrings("A", groups[1].attrs[0].value.string);
    try testing.expectEqual(@as(usize, 2), groups[1].children[0].items.len);
}

test "a song is by the account's current name, the record's copy only when it has none" {
    var value: track.Track = undefined;
    value.metadata.artist_name = "old name";
    value.artist = .{ .did = "did:plc:a", .profile = .{ .handle = "a.example", .display_name = "new name", .avatar_url = null } };
    try std.testing.expectEqualStrings("new name", artistName(value));
    for ([_][]const u8{ "", "A.example", "did:plc:a" }) |unnamed| {
        value.artist.profile.display_name = unnamed;
        try std.testing.expectEqualStrings("old name", artistName(value));
    }
    value.metadata.artist_name = null;
    try std.testing.expectEqualStrings("a.example", artistName(value));
}

test "suffix follows the delivered media type" {
    try testing.expectEqualStrings("mp3", suffixFor("audio/mpeg").?);
    try testing.expectEqualStrings("flac", suffixFor("AUDIO/FLAC").?);
    try testing.expect(suffixFor("video/mp4") == null);
    try testing.expectEqualStrings("audio/mpeg", normalize("mp3").?);
    try testing.expectEqualStrings("audio/wav", normalize("WAV").?);
    try testing.expectEqualStrings("audio/flac", normalize("audio/flac").?);
    try testing.expect(normalize("exe") == null);
}
