const std = @import("std");
const track = @import("../domain/track.zig");
const tag_cursor = @import("../identity/tag_cursor.zig");
const track_cursor = @import("../identity/track_cursor.zig");

pub const ListRequest = struct {
    collection: []const u8,
    scope: ListScope,
    limit: usize,
    after: ?track_cursor.Cursor,
    tags: []const []const u8 = &.{},
    hidden_tags: []const []const u8 = @import("../domain/tag_filter.zig").defaults,
};

pub const ListScope = union(enum) {
    discovery,
    artist: []const u8,
};

pub const ListItem = struct {
    value: track.Track,
    created_at_us: i64,
};

/// a discoverable track with every tag it carries, whatever the listing asks for
pub const CatalogEntry = struct {
    item: ListItem,
    tags: []const []const u8,
};

pub const Tag = struct {
    name: []const u8,
    track_count: i64,
    total_plays: i64,
    sources: struct { verified_repo: i64 = 0, legacy_plyr: i64 = 0 } = .{},
};

pub const TrackStore = struct {
    context: *anyopaque,
    get_by_uri_fn: *const fn (*anyopaque, std.mem.Allocator, []const u8) Error!?track.Track,
    list_public_fn: *const fn (*anyopaque, std.mem.Allocator, ListRequest) Error![]ListItem,
    ready_fn: *const fn (*anyopaque) bool,
    get_legacy_detail_fn: ?*const fn (*anyopaque, std.mem.Allocator, i32, []const u8) Error!?track.Track = null,
    get_detail_fn: ?*const fn (*anyopaque, std.mem.Allocator, []const u8) Error!?track.Track = null,

    resolve_fn: ?*const fn (*anyopaque, std.mem.Allocator, []const []const u8) Error![]const track.Track = null,

    tags_fn: ?*const fn (*anyopaque, std.mem.Allocator, []const u8, usize, ?tag_cursor.Cursor) Error![]const Tag = null,

    latest_by_artists_fn: ?*const fn (*anyopaque, std.mem.Allocator, []const u8, []const []const u8, usize) Error![]const track.Track = null,

    still_listed_fn: ?*const fn (*anyopaque, std.mem.Allocator, []const u8, []const []const u8) Error![]const []const u8 = null,

    catalog_fn: ?*const fn (*anyopaque, std.mem.Allocator, []const u8, usize) Error![]CatalogEntry = null,

    /// Those of `uris` the discovery listing can still show, in any order.
    pub fn stillListed(self: TrackStore, allocator: std.mem.Allocator, collection: []const u8, uris: []const []const u8) Error![]const []const u8 {
        return (self.still_listed_fn orelse return error.IndexUnavailable)(self.context, allocator, collection, uris);
    }

    /// Every track the discovery listing can show, at most `limit` of them.
    pub fn catalog(self: TrackStore, allocator: std.mem.Allocator, collection: []const u8, limit: usize) Error![]CatalogEntry {
        return (self.catalog_fn orelse return error.IndexUnavailable)(self.context, allocator, collection, limit);
    }

    /// Each artist's newest listed track, newest first, at most `limit` of them.
    pub fn latestByArtists(self: TrackStore, allocator: std.mem.Allocator, collection: []const u8, dids: []const []const u8, limit: usize) Error![]const track.Track {
        return (self.latest_by_artists_fn orelse return error.IndexUnavailable)(self.context, allocator, collection, dids, limit);
    }

    pub fn resolve(self: TrackStore, allocator: std.mem.Allocator, uris: []const []const u8) Error![]const track.Track {
        return (self.resolve_fn orelse return error.IndexUnavailable)(self.context, allocator, uris);
    }

    pub fn listTags(self: TrackStore, allocator: std.mem.Allocator, collection: []const u8, limit: usize, after: ?tag_cursor.Cursor) Error![]const Tag {
        return (self.tags_fn orelse return error.IndexUnavailable)(self.context, allocator, collection, limit, after);
    }

    pub const Error = error{
        IndexUnavailable,
        CorruptProjection,
        OutOfMemory,
    };

    pub fn getByUri(
        self: TrackStore,
        allocator: std.mem.Allocator,
        at_uri: []const u8,
    ) Error!?track.Track {
        return self.get_by_uri_fn(self.context, allocator, at_uri);
    }

    pub fn getDetail(self: TrackStore, allocator: std.mem.Allocator, at_uri: []const u8) Error!?track.Track {
        return (self.get_detail_fn orelse self.get_by_uri_fn)(self.context, allocator, at_uri);
    }

    pub fn getLegacyDetail(self: TrackStore, allocator: std.mem.Allocator, id: i32, collection: []const u8) Error!?track.Track {
        const get = self.get_legacy_detail_fn orelse return null;
        return get(self.context, allocator, id, collection);
    }

    pub fn listPublic(
        self: TrackStore,
        allocator: std.mem.Allocator,
        request: ListRequest,
    ) Error![]ListItem {
        return self.list_public_fn(self.context, allocator, request);
    }

    pub fn ready(self: TrackStore) bool {
        return self.ready_fn(self.context);
    }
};
