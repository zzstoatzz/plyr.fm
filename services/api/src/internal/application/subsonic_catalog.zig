//! Catalog reads for the Subsonic surface. Subsonic clients page by offset
//! (`offset`, `songOffset`) where the index pages by cursor, so these walk
//! cursor pages up to the requested window, bounded so a deep offset cannot
//! turn one request into a scan of the whole index.
//!
//! The surface is signed out: it lists and plays only what an anonymous
//! listener may, the same rule as embeds.

const std = @import("std");
const track = @import("../domain/track.zig");
const verified_list = @import("../domain/verified_list.zig");
const TrackStore = @import("../index/track_store.zig").TrackStore;
const VerifiedListStore = @import("../index/verified_list_store.zig").VerifiedListStore;
const SearchStore = @import("../index/search_store.zig").SearchStore;
const search = @import("../domain/search.zig");

/// deepest item a paged read reaches; past it a list reads as ended
pub const max_window: usize = 10_000;
const page_size: usize = 500;

pub const Error = error{ IndexUnavailable, CorruptProjection, OutOfMemory };

pub const Collections = struct {
    track: []const u8,
    list: []const u8,
    profile: []const u8,
};

/// Signed-out listening: public or unlisted, outside any space or legacy
/// gate, and not labeled as sexual or a copyright violation. Subsonic carries
/// no viewer, so the sensitive-audio setting reads as off.
pub fn listenable(value: track.Track) bool {
    if (value.access.visibility == .supporters) return false;
    if (value.access.space_uri != null or value.access.gate != null) return false;
    if (value.moderation.override == .exclude) return false;
    for ([_][]const []const u8{ value.moderation.self_labels, value.moderation.operator_labels, value.moderation.account_labels }) |labels| {
        for (labels) |label| {
            if (std.mem.eql(u8, label, "sexual") or std.mem.eql(u8, label, "porn") or
                std.mem.eql(u8, label, "copyright-violation")) return false;
        }
    }
    return true;
}

/// the web's rule for a public download (packages/core/src/downloads/model.ts)
pub fn downloadable(value: track.Track) bool {
    if (!listenable(value)) return false;
    const policy = value.access.download_policy orelse return false;
    return std.mem.eql(u8, policy, "open") or std.mem.eql(u8, policy, "ask");
}

/// Discoverable tracks, newest first, `[offset, offset + size)`.
pub fn tracks(allocator: std.mem.Allocator, store: TrackStore, collection: []const u8, offset: usize, size: usize) Error![]const track.Track {
    var kept: std.ArrayList(track.Track) = .empty;
    var after: ?@import("../identity/track_cursor.zig").Cursor = null;
    var seen: usize = 0;
    while (kept.items.len < size and seen < max_window) {
        const page = try store.listPublic(allocator, .{ .collection = collection, .scope = .discovery, .limit = page_size, .after = after });
        for (page) |item| {
            if (!listenable(item.value)) continue;
            if (seen >= offset and kept.items.len < size) try kept.append(allocator, item.value);
            seen += 1;
        }
        if (page.len < page_size) break;
        const last = page[page.len - 1];
        after = .{ .created_at_us = last.created_at_us, .at_uri = last.value.record.uri };
    }
    return kept.toOwnedSlice(allocator);
}

/// Albums or playlists, newest first; `owner` null reads everyone's.
pub fn lists(
    allocator: std.mem.Allocator,
    store: VerifiedListStore,
    collections: Collections,
    kind: verified_list.Kind,
    owner: ?[]const u8,
    offset: usize,
    size: usize,
) Error![]const verified_list.Summary {
    var kept: std.ArrayList(verified_list.Summary) = .empty;
    var after: ?@import("../identity/scoped_record_cursor.zig").Cursor = null;
    var seen: usize = 0;
    while (kept.items.len < size and seen < max_window) {
        const page = try store.listByOwner(allocator, .{
            .collection = collections.list,
            .profile_collection = collections.profile,
            .kind = kind,
            .owner_did = owner,
            .limit = page_size,
            .after = after,
        });
        for (page) |item| {
            // an album with nothing anyone can play is a draft to a listener
            if (item.value.metrics.available_count == 0) continue;
            if (seen >= offset and kept.items.len < size) try kept.append(allocator, item.value);
            seen += 1;
        }
        if (page.len < page_size) break;
        const last = page[page.len - 1];
        after = .{ .created_at_us = last.created_at_us, .at_uri = last.value.record.uri };
    }
    return kept.toOwnedSlice(allocator);
}

/// One album or playlist with only its listenable members' tracks, in order.
pub fn list(
    allocator: std.mem.Allocator,
    store: VerifiedListStore,
    collections: Collections,
    kind: verified_list.Kind,
    uri: []const u8,
) Error!?struct { detail: verified_list.Detail, tracks: []const track.Track } {
    const detail = try store.getByUri(allocator, .{
        .uri = uri,
        .list_collection = collections.list,
        .track_collection = collections.track,
        .profile_collection = collections.profile,
        .kind = kind,
    }) orelse return null;
    var kept: std.ArrayList(track.Track) = .empty;
    for (detail.members) |member| {
        if (member.availability != .available) continue;
        const value = member.track orelse continue;
        if (listenable(value)) try kept.append(allocator, value);
    }
    return .{ .detail = detail, .tracks = try kept.toOwnedSlice(allocator) };
}

pub const ArtistEntry = struct {
    did: []const u8,
    name: []const u8,
    album_count: usize,
    avatar_url: ?[]const u8,
};

/// Artists who have a listenable album, by name. Subsonic's artist index is
/// album-shaped; a track on no album is reached through search and shuffle.
pub fn artists(allocator: std.mem.Allocator, store: VerifiedListStore, collections: Collections) Error![]ArtistEntry {
    const albums = try lists(allocator, store, collections, .album, null, 0, max_window);
    var by_did: std.StringArrayHashMapUnmanaged(ArtistEntry) = .empty;
    for (albums) |album| {
        const entry = try by_did.getOrPut(allocator, album.owner.did);
        if (entry.found_existing) {
            entry.value_ptr.album_count += 1;
            continue;
        }
        const profile = album.owner.profile;
        entry.value_ptr.* = .{
            .did = album.owner.did,
            .name = if (profile) |p| (if (p.display_name.len > 0) p.display_name else p.handle) else album.owner.did,
            .album_count = 1,
            .avatar_url = if (profile) |p| p.avatar_url else null,
        };
    }
    const result = by_did.values();
    std.mem.sort(ArtistEntry, result, {}, struct {
        // names that don't start with a letter sort first, as one index group
        fn lessThan(_: void, left: ArtistEntry, right: ArtistEntry) bool {
            const left_letter = left.name.len > 0 and std.ascii.isAlphabetic(left.name[0]);
            const right_letter = right.name.len > 0 and std.ascii.isAlphabetic(right.name[0]);
            if (left_letter != right_letter) return right_letter;
            return std.ascii.lessThanIgnoreCase(left.name, right.name);
        }
    }.lessThan);
    return result;
}

pub const Window = struct { offset: usize, size: usize };

pub const Found = struct {
    tracks: []const track.Track = &.{},
    albums: []const search.Hit = &.{},
    artists: []const search.Hit = &.{},
};

/// A text search through the search index; the index ranks one page, so a
/// window past it is empty and a client paging through results stops.
pub fn find(
    allocator: std.mem.Allocator,
    search_store: SearchStore,
    track_store: TrackStore,
    collections: Collections,
    text: []const u8,
    song_window: Window,
    album_window: Window,
    artist_window: Window,
) Error!Found {
    const codepoints = std.unicode.utf8CountCodepoints(text) catch return .{};
    if (codepoints < 2) return .{};
    const hits = try search_store.search(allocator, .{
        .query = text,
        .types = .{ .track = song_window.size > 0, .album = album_window.size > 0, .artist = artist_window.size > 0, .playlist = false },
        .limit = 50,
        .track_collection = collections.track,
        .list_collection = collections.list,
        .profile_collection = collections.profile,
    });
    var track_uris: std.ArrayList([]const u8) = .empty;
    var album_hits: std.ArrayList(search.Hit) = .empty;
    var artist_hits: std.ArrayList(search.Hit) = .empty;
    for (hits) |hit| switch (hit.type) {
        .track => try track_uris.append(allocator, hit.record.uri),
        .album => try album_hits.append(allocator, hit),
        .artist => try artist_hits.append(allocator, hit),
        .playlist => {},
    };
    var kept: std.ArrayList(track.Track) = .empty;
    if (track_uris.items.len > 0) {
        for (try track_store.resolve(allocator, track_uris.items)) |value| if (listenable(value)) try kept.append(allocator, value);
    }
    return .{
        .tracks = slice(track.Track, kept.items, song_window),
        .albums = slice(search.Hit, album_hits.items, album_window),
        .artists = slice(search.Hit, artist_hits.items, artist_window),
    };
}

fn slice(comptime T: type, items: []const T, window: Window) []const T {
    if (window.offset >= items.len) return &.{};
    return items[window.offset..@min(items.len, window.offset + window.size)];
}

const testing = std.testing;

fn fixture(uri: []const u8) track.Track {
    return .{
        .id = "trk_x",
        .record = .{ .uri = uri, .cid = null, .revision = null, .collection = "fm.plyr.track", .rkey = "x" },
        .metadata = .{ .title = "x", .description = null, .album = null, .duration_seconds = 60, .created_at = "2026-12-01T00:00:00Z" },
        .artist = .{ .did = "did:plc:a", .profile = .{ .handle = "a.example", .display_name = "A", .avatar_url = null } },
        .media = .{ .artifacts = &.{}, .origins = &.{} },
        .access = .{ .visibility = .public, .in_discovery = true, .gate = null, .space_uri = null, .download_policy = "open" },
        .moderation = .{ .self_labels = &.{}, .operator_labels = &.{}, .override = null },
        .metrics = .{ .play_count = 0 },
        .projection = undefined,
    };
}

test "only what a signed-out listener may hear is listenable" {
    var value = fixture("at://did:plc:a/fm.plyr.track/x");
    try testing.expect(listenable(value));
    try testing.expect(downloadable(value));
    value.access.download_policy = "supporters";
    try testing.expect(listenable(value) and !downloadable(value));
    value.access.download_policy = null;
    try testing.expect(!downloadable(value));

    value = fixture("at://did:plc:a/fm.plyr.track/x");
    value.access.space_uri = "at://did:plc:a/space/fm.plyr.audio/supporters";
    try testing.expect(!listenable(value) and !downloadable(value));
    value = fixture("at://did:plc:a/fm.plyr.track/x");
    value.access.gate = .{ .type = "any" };
    try testing.expect(!listenable(value));
    value = fixture("at://did:plc:a/fm.plyr.track/x");
    value.access.visibility = .supporters;
    try testing.expect(!listenable(value));
    value = fixture("at://did:plc:a/fm.plyr.track/x");
    value.moderation.operator_labels = &.{"porn"};
    try testing.expect(!listenable(value));
    value = fixture("at://did:plc:a/fm.plyr.track/x");
    value.moderation.self_labels = &.{"sexual"};
    try testing.expect(!listenable(value));
    value = fixture("at://did:plc:a/fm.plyr.track/x");
    value.moderation.override = .exclude;
    try testing.expect(!listenable(value));
}

const FakeTracks = struct {
    all: []const track.Track,
    calls: usize = 0,

    fn store(self: *FakeTracks) TrackStore {
        return .{ .context = self, .get_by_uri_fn = undefined, .list_public_fn = listPublic, .ready_fn = undefined };
    }

    fn listPublic(context: *anyopaque, allocator: std.mem.Allocator, request: @import("../index/track_store.zig").ListRequest) TrackStore.Error![]@import("../index/track_store.zig").ListItem {
        const self: *FakeTracks = @ptrCast(@alignCast(context));
        self.calls += 1;
        var start: usize = 0;
        if (request.after) |after| {
            for (self.all, 0..) |value, index| if (std.mem.eql(u8, value.record.uri, after.at_uri)) {
                start = index + 1;
            };
        }
        const end = @min(self.all.len, start + request.limit);
        const items = try allocator.alloc(@import("../index/track_store.zig").ListItem, end - start);
        for (self.all[start..end], items, 0..) |value, *item, index| item.* = .{ .value = value, .created_at_us = @intCast(1_000_000 - start - index) };
        return items;
    }
};

test "track windows walk cursor pages and skip what is not listenable" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const all = try a.alloc(track.Track, 1203);
    for (all, 0..) |*value, index| {
        value.* = fixture(try std.fmt.allocPrint(a, "at://did:plc:a/fm.plyr.track/{d}", .{index}));
        if (index % 10 == 0) value.*.access.gate = .{ .type = "any" };
    }
    var fake: FakeTracks = .{ .all = all };
    const window = try tracks(a, fake.store(), "fm.plyr.track", 1000, 50);
    try testing.expectEqual(@as(usize, 50), window.len);
    // 1000 listenable tracks come before index 1112 (every tenth is gated)
    try testing.expectEqualStrings("at://did:plc:a/fm.plyr.track/1112", window[0].record.uri);
    try testing.expectEqual(@as(usize, 3), fake.calls);
    const tail = try tracks(a, fake.store(), "fm.plyr.track", 1080, 50);
    try testing.expectEqual(@as(usize, 2), tail.len);
}
