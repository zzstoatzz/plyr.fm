//! Reads which tracks a record in another app links to, and what to show of it.
//!
//! No list of apps: a record counts by holding a track's page address or its
//! AT-URI in any string, and its app is the start of its collection's name.

const std = @import("std");
const zat = @import("zat");
const mentions = @import("../application/track_mentions.zig");
const track_id = @import("../identity/track_id.zig");

const Cbor = zat.cbor.Value;

const site = "https://plyr.fm/";
/// A post with more tracks than this is a list of links, and the rest are left out.
pub const max_subjects = 16;
const max_depth = 32;
const max_text_bytes = 2048;
const max_url_bytes = 2048;
/// what someone plays or is playing isn't a share of it
const not_shares = [_][]const u8{ ".actor.status", ".feed.play" };

pub const Share = struct {
    /// the tracks it links to, by AT-URI and by the number old links carry
    subject_uris: []const []const u8,
    legacy_ids: []const i32,
    app: []const u8,
    text: ?[]const u8,
    page: ?Page,
    /// as written; null when it has no usable one
    created_at: ?Written,
};

/// Where the record's own page is: an address, or a path on the site another record names.
pub const Page = struct { site: []const u8, path: []const u8 };

pub const Written = struct { text: []const u8, micros: i64 };

/// Whether a record of `collection` by `did` can be a share at all.
pub fn eligible(track_collection: []const u8, did: []const u8, collection: []const u8) bool {
    if (std.mem.startsWith(u8, collection, mentions.ownNamespace(track_collection))) return false;
    for (not_shares) |suffix| if (std.mem.endsWith(u8, collection, suffix)) return false;
    return !std.mem.eql(u8, did, mentions.moderation_did);
}

/// The cheap look every record in the network gets: no memory, no decoding.
pub fn mayLink(track_collection: []const u8, record: std.json.Value) bool {
    var look: struct {
        track_collection: []const u8,
        found: bool = false,
        fn visit(self: *@This(), string: []const u8) error{OutOfMemory}!void {
            if (self.found) return;
            self.found = std.mem.find(u8, string, site) != null or trackUri(self.track_collection, string);
        }
    } = .{ .track_collection = track_collection };
    walk(record, 0, &look) catch unreachable;
    return look.found;
}

/// Null when it links to no track.
pub fn read(allocator: std.mem.Allocator, track_collection: []const u8, collection: []const u8, record: Cbor) error{OutOfMemory}!?Share {
    var links: Links = .{ .allocator = allocator, .track_collection = track_collection };
    try walk(record, 0, &links);
    if (links.uris.items.len == 0 and links.legacy.items.len == 0) return null;
    return .{
        .subject_uris = links.uris.items,
        .legacy_ids = links.legacy.items,
        .app = appOf(collection, record),
        .text = textOf(record),
        .page = if (record.getString("site")) |base| if (record.getString("path")) |path| .{ .site = base, .path = path } else null else null,
        .created_at = createdAt(record),
    };
}

/// The address of a page, when it makes one a browser can open.
pub fn pageUrl(allocator: std.mem.Allocator, base: []const u8, path: []const u8) error{OutOfMemory}!?[]const u8 {
    const url = try mentions.pageUrl(allocator, base, path) orelse return null;
    return if (url.len <= max_url_bytes and std.unicode.utf8ValidateSlice(url)) url else null;
}

const Links = struct {
    allocator: std.mem.Allocator,
    track_collection: []const u8,
    uris: std.ArrayList([]const u8) = .empty,
    legacy: std.ArrayList(i32) = .empty,

    fn visit(self: *Links, string: []const u8) error{OutOfMemory}!void {
        if (trackUri(self.track_collection, string)) return self.add(string);
        var rest = string;
        while (std.mem.find(u8, rest, site)) |at| {
            rest = rest[at + site.len ..];
            const path = if (std.mem.startsWith(u8, rest, "embed/")) rest["embed/".len..] else rest;
            if (!std.mem.startsWith(u8, path, "track/")) continue;
            const tail = path["track/".len..];
            var end: usize = 0;
            while (end < tail.len and (std.ascii.isAlphanumeric(tail[end]) or std.mem.findScalar(u8, "-_.~:", tail[end]) != null)) end += 1;
            // a sentence can end right after the link
            const id = std.mem.trimEnd(u8, tail[0..end], ".:");
            if (track_id.parseLegacy(id)) |number| {
                if (self.full() or std.mem.findScalar(i32, self.legacy.items, number) != null) continue;
                try self.legacy.append(self.allocator, number);
                continue;
            }
            // an id names a URI, short or long; neither comes close to this
            var buffer: [1024]u8 = undefined;
            const uri = track_id.decodeAnyForm(&buffer, id) catch continue;
            if (trackUri(self.track_collection, uri)) try self.add(uri);
        }
    }

    fn add(self: *Links, uri: []const u8) error{OutOfMemory}!void {
        if (self.full()) return;
        for (self.uris.items) |kept| if (std.mem.eql(u8, kept, uri)) return;
        try self.uris.append(self.allocator, try self.allocator.dupe(u8, uri));
    }

    fn full(self: *const Links) bool {
        return self.uris.items.len + self.legacy.items.len >= max_subjects;
    }
};

fn trackUri(track_collection: []const u8, string: []const u8) bool {
    if (!std.mem.startsWith(u8, string, "at://did:")) return false;
    const uri = zat.AtUri.parse(string) orelse return false;
    return std.mem.eql(u8, uri.collection() orelse return false, track_collection) and
        zat.Did.parse(uri.authority()) != null and
        zat.Rkey.parse(uri.rkey() orelse return false) != null;
}

/// Every string in a record, as the stream sends it or as its repository holds it.
fn walk(value: anytype, depth: usize, visitor: anytype) error{OutOfMemory}!void {
    if (depth == max_depth) return;
    if (@TypeOf(value) == Cbor) switch (value) {
        .text => |string| try visitor.visit(string),
        .array => |items| for (items) |item| try walk(item, depth + 1, visitor),
        .map => |entries| for (entries) |entry| try walk(entry.value, depth + 1, visitor),
        else => {},
    } else switch (value) {
        .string => |string| try visitor.visit(string),
        .array => |items| for (items.items) |item| try walk(item, depth + 1, visitor),
        .object => |fields| for (fields.values()) |field| try walk(field, depth + 1, visitor),
        else => {},
    }
}

/// Several blog apps write one kind of record, so theirs comes from what the post is made of.
fn appOf(collection: []const u8, record: Cbor) []const u8 {
    if (std.mem.eql(u8, collection, mentions.document_collection)) {
        if (record.get("content")) |content| if (content.getString("$type")) |made_of| {
            if (mentions.validNsid(made_of)) return mentions.authority(made_of);
        };
    }
    return mentions.authority(collection);
}

/// Its words, or its title. What its author put a label on is listed without them.
fn textOf(record: Cbor) ?[]const u8 {
    if (record.get("labels")) |labels| if (labels.getArray("values")) |values| if (values.len > 0) return null;
    const written = nonEmpty(record.getString("text")) orelse nonEmpty(record.getString("title")) orelse return null;
    if (!std.unicode.utf8ValidateSlice(written) or std.mem.findScalar(u8, written, 0) != null) return null;
    if (written.len <= max_text_bytes) return written;
    var end: usize = max_text_bytes;
    while (written[end] & 0xC0 == 0x80) end -= 1;
    return written[0..end];
}

fn nonEmpty(text: ?[]const u8) ?[]const u8 {
    const trimmed = std.mem.trim(u8, text orelse return null, " \t\r\n");
    return if (trimmed.len == 0) null else trimmed;
}

fn createdAt(record: Cbor) ?Written {
    for ([_][]const u8{ "createdAt", "publishedAt" }) |name| {
        const text = record.getString(name) orelse continue;
        const parsed = zat.Datetime.parse(text) orelse continue;
        if (parsed.micros >= 0) return .{ .text = text, .micros = parsed.micros };
    }
    return null;
}

// --- tests -----------------------------------------------------------------

const testing = std.testing;
const tracks = "fm.plyr.track";
const song = "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/fm.plyr.track/3m123abcdef2k";

fn fromJson(a: std.mem.Allocator, json: []const u8) !struct { json: std.json.Value, cbor: Cbor } {
    const value = try std.json.parseFromSliceLeaky(std.json.Value, a, json, .{});
    return .{ .json = value, .cbor = try toCbor(a, value) };
}

/// For tests: a record as its repository would hold it.
pub fn toCbor(a: std.mem.Allocator, value: std.json.Value) !Cbor {
    return switch (value) {
        .string => |s| .{ .text = s },
        .array => |items| blk: {
            const out = try a.alloc(Cbor, items.items.len);
            for (items.items, out) |item, *o| o.* = try toCbor(a, item);
            break :blk .{ .array = out };
        },
        .object => |fields| blk: {
            const out = try a.alloc(Cbor.MapEntry, fields.count());
            for (fields.keys(), fields.values(), out) |key, field, *o| o.* = .{ .key = key, .value = try toCbor(a, field) };
            break :blk .{ .map = out };
        },
        else => .null,
    };
}

test "a post's links, in every form a track's address takes" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var id_buffer: [256]u8 = undefined;
    const id = try track_id.encode(&id_buffer, song);
    const post = try fromJson(a, try a.print(
        \\{{"text":"listen: https://plyr.fm/track/{s}. and https://plyr.fm/track/1667?t=90, not https://plyr.fm/u/x",
        \\"embed":{{"external":{{"uri":"https://plyr.fm/embed/track/{s}?t=90"}}}},
        \\"cards":[{{"subject":{{"uri":"at://did:web:a.example/fm.plyr.track/two"}}}}],
        \\"createdAt":"2027-01-02T08:00:00Z"}}
    , .{ id, id }));
    try testing.expect(mayLink(tracks, post.json));
    const share = (try read(a, tracks, "app.bsky.feed.post", post.cbor)).?;
    try testing.expectEqual(@as(usize, 2), share.subject_uris.len);
    try testing.expectEqualStrings(song, share.subject_uris[0]);
    try testing.expectEqualStrings("at://did:web:a.example/fm.plyr.track/two", share.subject_uris[1]);
    try testing.expectEqualSlices(i32, &.{1667}, share.legacy_ids);
    try testing.expectEqualStrings("app.bsky", share.app);
    try testing.expectEqual(@as(i64, 1_798_876_800_000_000), share.created_at.?.micros);
    try testing.expect(share.page == null);
}

test "what isn't a share" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    for ([_][]const u8{
        \\{"text":"i like plyr.fm/track/trk_abc"}
        ,
        \\{"text":"https://example.com/track/1"}
        ,
        \\{"uri":"at://did:plc:a/fm.plyr.trackish/one"}
        ,
    }) |json| try testing.expect(!mayLink(tracks, (try fromJson(a, json)).json));
    // close enough for the first look, and no further
    for ([_][]const u8{
        \\{"text":"https://plyr.fm/track/trk_shortened... https://plyr.fm/track/ https://plyr.fm/u/someone"}
        ,
        \\{"text":"https://plyr.fm/"}
        ,
    }) |json| {
        const both = try fromJson(a, json);
        try testing.expect(mayLink(tracks, both.json));
        try testing.expect(try read(a, tracks, "app.bsky.feed.post", both.cbor) == null);
    }
    try testing.expect(eligible(tracks, "did:plc:a", "app.bsky.feed.post"));
    try testing.expect(!eligible(tracks, "did:plc:a", "fm.plyr.comment"));
    try testing.expect(!eligible(tracks, "did:plc:a", "fm.teal.alpha.feed.play"));
    try testing.expect(!eligible(tracks, "did:plc:a", "fm.teal.alpha.actor.status"));
    try testing.expect(!eligible(tracks, mentions.moderation_did, "app.bsky.feed.post"));
}

test "a blog post's app, title and page; a labelled one keeps its words; long words end on a letter" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const blog = try fromJson(a,
        \\{"title":"songs i like","site":"https://a.example/","path":"/songs","publishedAt":"2027-01-02T08:00:00Z",
        \\"content":{"$type":"pub.leaflet.content","pages":["https://plyr.fm/track/7"]}}
    );
    const share = (try read(a, tracks, "site.standard.document", blog.cbor)).?;
    try testing.expectEqualStrings("pub.leaflet", share.app);
    try testing.expectEqualStrings("songs i like", share.text.?);
    try testing.expectEqualStrings("https://a.example/songs", (try pageUrl(a, share.page.?.site, share.page.?.path)).?);
    try testing.expect(share.created_at != null);

    const labelled = try fromJson(a,
        \\{"text":"https://plyr.fm/track/7","labels":{"values":[{"val":"graphic-media"}]}}
    );
    try testing.expect((try read(a, tracks, "app.bsky.feed.post", labelled.cbor)).?.text == null);

    const accents: [2000][2]u8 = @splat("é".*);
    const long = try a.print("https://plyr.fm/track/7 x{s}", .{std.mem.asBytes(&accents)});
    const cut = (try read(a, tracks, "app.bsky.feed.post", .{ .map = &.{.{ .key = "text", .value = .{ .text = long } }} })).?.text.?;
    try testing.expect(cut.len <= max_text_bytes and cut.len >= max_text_bytes - 1);
    try testing.expect(std.unicode.utf8ValidateSlice(cut));
}
