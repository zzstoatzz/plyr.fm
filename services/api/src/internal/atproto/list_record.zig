//! Structural decoder for an `fm.plyr.list` DAG-CBOR record.
//!
//! This intentionally consumes `zat.cbor.Value`, not Jetstream's Lex-JSON
//! representation. The caller must obtain the value from a content-addressed
//! CAR block after repository verification; parsing is not itself proof that
//! a repository contained the record.

const std = @import("std");
const zat = @import("zat");
const lexicon_value = @import("lexicon_value.zig");
const lexicon_string = @import("../text/lexicon_string.zig");

pub const max_items: usize = 500;

pub const ListType = enum {
    album,
    playlist,
    liked,

    fn parse(value: []const u8) ?ListType {
        return std.meta.stringToEnum(ListType, value);
    }
};

pub const StrongRef = struct {
    uri: []const u8,
    cid: zat.Cid,
};

pub const Record = struct {
    list_type: ListType,
    name: ?[]const u8,
    cover_blob: ?zat.Cid,
    items: []StrongRef,
    created_at: []const u8,
    updated_at: ?[]const u8,
};

pub const Error = error{
    InvalidRecord,
    WrongRecordType,
    UnknownListType,
    InvalidName,
    InvalidDatetime,
    TooManyItems,
    InvalidStrongRefSubject,
    InvalidStrongRefUri,
    InvalidStrongRefCid,
    WrongItemCollection,
    OutOfMemory,
};

pub fn parse(
    allocator: std.mem.Allocator,
    value: zat.cbor.Value,
    list_collection: []const u8,
    track_collection: []const u8,
) Error!Record {
    const record_type = value.getString("$type") orelse return error.InvalidRecord;
    if (!std.mem.eql(u8, record_type, list_collection)) return error.WrongRecordType;

    const raw_list_type = value.getString("listType") orelse return error.UnknownListType;
    const list_type = ListType.parse(raw_list_type) orelse return error.UnknownListType;
    const raw_items = value.getArray("items") orelse return error.InvalidRecord;
    if (raw_items.len > max_items) return error.TooManyItems;

    const created_at = value.getString("createdAt") orelse return error.InvalidRecord;
    if (!lexicon_value.validDatetime(created_at)) return error.InvalidDatetime;
    const updated_at = optionalString(value, "updatedAt") catch return error.InvalidRecord;
    if (updated_at) |timestamp| {
        if (!lexicon_value.validDatetime(timestamp)) return error.InvalidDatetime;
    }
    // plyr's old app let album names run past the lexicon's 64; keep the list, shorten the name
    const name = if (optionalString(value, "name") catch return error.InvalidRecord) |text|
        lexicon_string.truncate(text, 256, 64) catch return error.InvalidName
    else
        null;

    const items = try allocator.alloc(StrongRef, raw_items.len);

    for (raw_items, items) |raw_item, *item| {
        item.* = try parseItem(allocator, raw_item, track_collection);
    }

    return .{
        .list_type = list_type,
        .name = name,
        .cover_blob = coverBlob(value),
        .items = items,
        .created_at = created_at,
        .updated_at = updated_at,
    };
}

/// The image a record holds as its cover, when it is one the lexicons accept.
pub fn coverBlob(value: zat.cbor.Value) ?zat.Cid {
    const field = value.get("imageBlob") orelse return null;
    const blob_type = field.getString("$type") orelse return null;
    if (!std.mem.eql(u8, blob_type, "blob")) return null;
    const cid = field.getCid("ref") orelse return null;
    const parsed = zat.Cid.fromBytes(cid.raw) catch return null;
    if (parsed.codec() != zat.cbor.Codec.raw) return null;
    const size = field.getUint("size") orelse return null;
    if (size == 0 or size > 10_000_000) return null;
    const mime_type = field.getString("mimeType") orelse return null;
    for ([_][]const u8{ "image/png", "image/jpeg", "image/webp", "image/gif" }) |accepted| {
        if (std.mem.eql(u8, accepted, mime_type)) return cid;
    }
    return null;
}

fn optionalString(value: zat.cbor.Value, key: []const u8) !?[]const u8 {
    const field = value.get(key) orelse return null;
    return switch (field) {
        .text => |text| text,
        else => error.InvalidRecord,
    };
}

fn parseItem(
    allocator: std.mem.Allocator,
    value: zat.cbor.Value,
    track_collection: []const u8,
) Error!StrongRef {
    const subject = value.get("subject") orelse return error.InvalidStrongRefSubject;
    const uri = subject.getString("uri") orelse return error.InvalidStrongRefUri;

    const parsed_uri = zat.AtUri.parse(uri) orelse return error.InvalidStrongRefUri;
    if (zat.Did.parse(parsed_uri.authority()) == null or !parsed_uri.hasRkey())
        return error.InvalidStrongRefUri;
    const collection = parsed_uri.collection() orelse return error.InvalidStrongRefUri;
    if (!std.mem.eql(u8, collection, track_collection)) return error.WrongItemCollection;
    const cid = lexicon_value.strongRefCid(allocator, subject) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.InvalidCid => return error.InvalidStrongRefCid,
    };

    return .{ .uri = uri, .cid = cid };
}

// The entries reference the caller's `items`, so they cannot be a function-
// local array returned by address; the caller owns the storage.
fn fixtureRecord(entries: *[5]zat.cbor.Value.MapEntry, items: []const zat.cbor.Value) zat.cbor.Value {
    entries.* = .{
        .{ .key = "$type", .value = .{ .text = "fm.plyr.dev.list" } },
        .{ .key = "listType", .value = .{ .text = "album" } },
        .{ .key = "name", .value = .{ .text = "An Album" } },
        .{ .key = "items", .value = .{ .array = items } },
        .{ .key = "createdAt", .value = .{ .text = "2026-08-08T12:00:00Z" } },
    };
    return .{ .map = entries };
}

test "list record preserves verified strong-reference order" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    const cid_a = try zat.Cid.forDagCbor(a, "track-a");
    const cid_b = try zat.Cid.forDagCbor(a, "track-b");
    const items = [_]zat.cbor.Value{
        .{ .map = &.{.{ .key = "subject", .value = .{ .map = &.{
            .{ .key = "uri", .value = .{ .text = "at://did:plc:a/fm.plyr.dev.track/a" } },
            .{ .key = "cid", .value = .{ .text = try cid_a.toString(a) } },
        } } }} },
        .{ .map = &.{.{ .key = "subject", .value = .{ .map = &.{
            .{ .key = "uri", .value = .{ .text = "at://did:plc:b/fm.plyr.dev.track/b" } },
            .{ .key = "cid", .value = .{ .text = try cid_b.toString(a) } },
        } } }} },
    };

    var entries_items: [5]zat.cbor.Value.MapEntry = undefined;
    const record = try parse(a, fixtureRecord(&entries_items, &items), "fm.plyr.dev.list", "fm.plyr.dev.track");
    try std.testing.expectEqual(ListType.album, record.list_type);
    try std.testing.expectEqual(@as(usize, 2), record.items.len);
    try std.testing.expectEqualStrings("at://did:plc:a/fm.plyr.dev.track/a", record.items[0].uri);
    try std.testing.expectEqualStrings("at://did:plc:b/fm.plyr.dev.track/b", record.items[1].uri);
}

test "list record rejects CID links, malformed CIDs, and cross-environment members" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const cid = try zat.Cid.forDagCbor(a, "track");

    const text_cid_items = [_]zat.cbor.Value{.{ .map = &.{.{ .key = "subject", .value = .{ .map = &.{
        .{ .key = "uri", .value = .{ .text = "at://did:plc:a/fm.plyr.dev.track/a" } },
        .{ .key = "cid", .value = .{ .text = "bafy-not-a-cid" } },
    } } }} }};

    var entries_text_cid_items: [5]zat.cbor.Value.MapEntry = undefined;
    try std.testing.expectError(
        error.InvalidStrongRefCid,
        parse(a, fixtureRecord(&entries_text_cid_items, &text_cid_items), "fm.plyr.dev.list", "fm.plyr.dev.track"),
    );

    // strongRef.cid is a string; a tag-42 link is not a valid encoding.
    const link_cid_items = [_]zat.cbor.Value{.{ .map = &.{.{ .key = "subject", .value = .{ .map = &.{
        .{ .key = "uri", .value = .{ .text = "at://did:plc:a/fm.plyr.dev.track/a" } },
        .{ .key = "cid", .value = .{ .cid = cid } },
    } } }} }};

    var entries_link_cid_items: [5]zat.cbor.Value.MapEntry = undefined;
    try std.testing.expectError(
        error.InvalidStrongRefCid,
        parse(a, fixtureRecord(&entries_link_cid_items, &link_cid_items), "fm.plyr.dev.list", "fm.plyr.dev.track"),
    );

    const foreign_items = [_]zat.cbor.Value{.{ .map = &.{.{ .key = "subject", .value = .{ .map = &.{
        .{ .key = "uri", .value = .{ .text = "at://did:plc:a/fm.plyr.track/a" } },
        .{ .key = "cid", .value = .{ .text = try cid.toString(a) } },
    } } }} }};

    var entries_foreign_items: [5]zat.cbor.Value.MapEntry = undefined;
    try std.testing.expectError(
        error.WrongItemCollection,
        parse(a, fixtureRecord(&entries_foreign_items, &foreign_items), "fm.plyr.dev.list", "fm.plyr.dev.track"),
    );
}

test "list name observes lexicon byte and grapheme limits" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();

    var combining_name: std.ArrayList(u8) = .empty;
    defer combining_name.deinit(a);
    for (0..64) |_| try combining_name.appendSlice(a, "e\u{301}");

    const valid: zat.cbor.Value = .{ .map = &.{
        .{ .key = "$type", .value = .{ .text = "fm.plyr.dev.list" } },
        .{ .key = "listType", .value = .{ .text = "album" } },
        .{ .key = "name", .value = .{ .text = combining_name.items } },
        .{ .key = "items", .value = .{ .array = &.{} } },
        .{ .key = "createdAt", .value = .{ .text = "2026-08-08T12:00:00Z" } },
    } };
    _ = try parse(a, valid, "fm.plyr.dev.list", "fm.plyr.dev.track");

    try combining_name.appendSlice(a, "x");
    const too_many: zat.cbor.Value = .{ .map = &.{
        .{ .key = "$type", .value = .{ .text = "fm.plyr.dev.list" } },
        .{ .key = "listType", .value = .{ .text = "album" } },
        .{ .key = "name", .value = .{ .text = combining_name.items } },
        .{ .key = "items", .value = .{ .array = &.{} } },
        .{ .key = "createdAt", .value = .{ .text = "2026-08-08T12:00:00Z" } },
    } };
    // plyr's old app allowed long album names: shortened to the limit, not rejected
    try std.testing.expectEqual(combining_name.items.len - 1, (try parse(a, too_many, "fm.plyr.dev.list", "fm.plyr.dev.track")).name.?.len);

    const too_wide = &@as([257]u8, @splat('x'));
    const too_wide_record: zat.cbor.Value = .{ .map = &.{
        .{ .key = "$type", .value = .{ .text = "fm.plyr.dev.list" } },
        .{ .key = "listType", .value = .{ .text = "album" } },
        .{ .key = "name", .value = .{ .text = too_wide } },
        .{ .key = "items", .value = .{ .array = &.{} } },
        .{ .key = "createdAt", .value = .{ .text = "2026-08-08T12:00:00Z" } },
    } };
    try std.testing.expectEqual(@as(usize, 64), (try parse(a, too_wide_record, "fm.plyr.dev.list", "fm.plyr.dev.track")).name.?.len);
}

test "list timestamps use the ATProto datetime profile" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const malformed: zat.cbor.Value = .{ .map = &.{
        .{ .key = "$type", .value = .{ .text = "fm.plyr.dev.list" } },
        .{ .key = "listType", .value = .{ .text = "playlist" } },
        .{ .key = "items", .value = .{ .array = &.{} } },
        .{ .key = "createdAt", .value = .{ .text = "yesterday" } },
    } };
    try std.testing.expectError(
        error.InvalidDatetime,
        parse(a, malformed, "fm.plyr.dev.list", "fm.plyr.dev.track"),
    );
}
