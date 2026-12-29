//! Records in other apps that point at a track, from
//! internal/application/track_mentions.zig. The clients read
//! `getTrackMentionAccounts`; `getTrackMentions` and `getTrackMentionRecords`
//! answer the versions of them from before 2026-12-29.

const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");
const query = @import("../internal/http/query.zig");
const get_track = @import("../internal/application/get_track.zig");
const client_app = @import("../internal/client_app.zig");
const track_mentions = @import("../internal/application/track_mentions.zig");
const TrackStore = @import("../internal/index/track_store.zig").TrackStore;

pub fn trackMentions(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    store: ?TrackStore,
    collection: []const u8,
    mentions: ?*track_mentions.Mentions,
    cors: response.CorsPolicy,
    id: []const u8,
    request_id: []const u8,
) !void {
    const track = switch (get_track.execute(allocator, store, collection, id)) {
        .found => |value| value,
        .invalid_id => return response.apiError(request, .invalid_request, request_id, cors),
        .not_found => return response.apiError(request, .not_found, request_id, cors),
        .internal_error => return response.apiError(request, .internal_error, request_id, cors),
        .unavailable => return response.apiError(request, .service_unavailable, request_id, cors),
    };
    const list = if (mentions) |shared| try track_mentions.forTrack(shared, allocator, io, collection, track, askerOf(request)) else "[]";
    const body = try allocator.print("{{\"mentions\":{s}}}", .{list});
    try response.json(request, .ok, body, request_id, cors);
}

fn askerOf(request: *const Exchange) track_mentions.Asker {
    return if (client_app.isCrawler(request.header("user-agent") orelse "")) .crawler else .person;
}

pub fn accounts(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    store: ?TrackStore,
    collection: []const u8,
    mentions: ?*track_mentions.Mentions,
    cors: response.CorsPolicy,
    id: []const u8,
    request_id: []const u8,
) !void {
    const options = parsePage(allocator, request.target) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return response.apiError(request, .invalid_request, request_id, cors),
    };
    const track = switch (get_track.execute(allocator, store, collection, id)) {
        .found => |value| value,
        .invalid_id => return response.apiError(request, .invalid_request, request_id, cors),
        .not_found => return response.apiError(request, .not_found, request_id, cors),
        .internal_error => return response.apiError(request, .internal_error, request_id, cors),
        .unavailable => return response.apiError(request, .service_unavailable, request_id, cors),
    };
    const page: track_mentions.Accounts = if (mentions) |shared|
        try track_mentions.listAccounts(shared, allocator, io, collection, track, askerOf(request), options.offset, options.limit)
    else
        .{ .total = 0, .data = &.{} };
    const body = try std.json.Stringify.valueAlloc(allocator, page, .{ .emit_null_optional_fields = false });
    try response.json(request, .ok, body, request_id, cors);
}

const PageOptions = struct { limit: usize = default_limit, offset: usize = 0 };

fn parsePage(allocator: std.mem.Allocator, target: []const u8) !PageOptions {
    var limit: ?usize = null;
    var offset: ?usize = null;
    var pairs = query.Iterator.init(allocator, target);
    while (try pairs.next()) |pair| {
        const slot = if (std.mem.eql(u8, pair.name, "limit")) &limit else if (std.mem.eql(u8, pair.name, "cursor")) &offset else return error.InvalidQuery;
        if (slot.* != null) return error.InvalidQuery;
        slot.* = query.parseDecimal(usize, pair.value) catch return error.InvalidQuery;
    }
    if (limit) |value| if (value < 1 or value > max_limit) return error.InvalidQuery;
    return .{ .limit = limit orelse default_limit, .offset = offset orelse 0 };
}

pub const default_limit: usize = 25;
pub const max_limit: usize = 100;
/// apps rename collections (teal.fm has two for a play); a client asks for both at once
const max_collections = 8;

const Options = struct {
    collections: []const []const u8,
    app: ?[]const u8 = null,
    group: track_mentions.Group = .record,
    limit: usize = default_limit,
    offset: usize = 0,
};

pub fn records(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    store: ?TrackStore,
    collection: []const u8,
    mentions: ?*track_mentions.Mentions,
    cors: response.CorsPolicy,
    id: []const u8,
    request_id: []const u8,
) !void {
    const options = parseOptions(allocator, request.target) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return response.apiError(request, .invalid_request, request_id, cors),
    };
    const track = switch (get_track.execute(allocator, store, collection, id)) {
        .found => |value| value,
        .invalid_id => return response.apiError(request, .invalid_request, request_id, cors),
        .not_found => return response.apiError(request, .not_found, request_id, cors),
        .internal_error => return response.apiError(request, .internal_error, request_id, cors),
        .unavailable => return response.apiError(request, .service_unavailable, request_id, cors),
    };
    const shared = mentions orelse return response.apiError(request, .service_unavailable, request_id, cors);
    const page = track_mentions.listRecords(shared, allocator, io, collection, track, options.collections, options.app, options.group, options.offset, options.limit) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => {
            std.log.warn("mention records unavailable for {s}: {s}", .{ track.record.uri, @errorName(err) });
            return response.apiError(request, .service_unavailable, request_id, cors);
        },
    };
    const body = try std.json.Stringify.valueAlloc(allocator, page, .{ .emit_null_optional_fields = false });
    try response.json(request, .ok, body, request_id, cors);
}

fn parseOptions(allocator: std.mem.Allocator, target: []const u8) !Options {
    var collections: std.ArrayList([]const u8) = .empty;
    var app: ?[]const u8 = null;
    var group: ?track_mentions.Group = null;
    var limit: ?usize = null;
    var offset: ?usize = null;
    var pairs = query.Iterator.init(allocator, target);
    while (try pairs.next()) |pair| {
        if (std.mem.eql(u8, pair.name, "collection")) {
            if (collections.items.len == max_collections or !track_mentions.validNsid(pair.value)) return error.InvalidQuery;
            for (collections.items) |seen| if (std.mem.eql(u8, seen, pair.value)) return error.InvalidQuery;
            try collections.append(allocator, pair.value);
        } else if (std.mem.eql(u8, pair.name, "app")) {
            if (app != null or pair.value.len == 0) return error.InvalidQuery;
            app = pair.value;
        } else if (std.mem.eql(u8, pair.name, "group")) {
            if (group != null) return error.InvalidQuery;
            group = std.meta.stringToEnum(track_mentions.Group, pair.value) orelse return error.InvalidQuery;
        } else if (std.mem.eql(u8, pair.name, "limit")) {
            if (limit != null) return error.InvalidQuery;
            const value = query.parseDecimal(usize, pair.value) catch return error.InvalidQuery;
            if (value < 1 or value > max_limit) return error.InvalidQuery;
            limit = value;
        } else if (std.mem.eql(u8, pair.name, "cursor")) {
            if (offset != null) return error.InvalidQuery;
            offset = query.parseDecimal(usize, pair.value) catch return error.InvalidQuery;
        } else return error.InvalidQuery;
    }
    if (collections.items.len == 0) return error.InvalidQuery;
    return .{
        .collections = collections.items,
        .app = app,
        .group = group orelse .record,
        .limit = limit orelse default_limit,
        .offset = offset orelse 0,
    };
}

test "a record page names its collections and stays bounded" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const options = try parseOptions(a, "/xrpc?collection=fm.teal.feed.play&collection=fm.teal.alpha.feed.play&app=fm.teal&group=account&cursor=25");
    try std.testing.expectEqual(@as(usize, 2), options.collections.len);
    try std.testing.expectEqualStrings("fm.teal", options.app.?);
    try std.testing.expectEqual(track_mentions.Group.account, options.group);
    try std.testing.expectEqual(@as(usize, 25), options.offset);
    try std.testing.expectEqual(default_limit, options.limit);
    for ([_][]const u8{
        "/xrpc",
        "/xrpc?collection=bad",
        "/xrpc?collection=a.b.c&collection=a.b.c",
        "/xrpc?collection=a.b.c&group=app",
        "/xrpc?collection=a.b.c&app=",
        "/xrpc?collection=a.b.c&limit=101",
        "/xrpc?collection=a.b.c&cursor=x",
        "/xrpc?collection=a.b.c&other=1",
    }) |target| try std.testing.expectError(error.InvalidQuery, parseOptions(a, target));
}

test "a page of accounts takes a limit and a cursor, once each" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    try std.testing.expectEqual(PageOptions{}, try parsePage(a, "/xrpc"));
    try std.testing.expectEqual(PageOptions{ .limit = 5, .offset = 25 }, try parsePage(a, "/xrpc?limit=5&cursor=25"));
    for ([_][]const u8{ "/xrpc?limit=0", "/xrpc?limit=101", "/xrpc?cursor=x", "/xrpc?limit=5&limit=5", "/xrpc?group=1" }) |target|
        try std.testing.expectError(error.InvalidQuery, parsePage(a, target));
}
