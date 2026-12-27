//! A listener's app says a play failed on the device. The API cannot see that
//! failure (the audio comes from a media origin, the error from the phone's
//! player), so the app reports it here and it ships to Logfire as a warning.
//! Only what explains the failure is kept: the track, where the app stopped,
//! the player's message, the audio host, the app build and the device's
//! recent playback events (hosts only). A track only its artist can play is
//! never named, and neither is the server it sits on. No account,
//! no full URL (signed URLs carry secrets), no listener ID.

const std = @import("std");
const logfire = @import("logfire");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");
const get_playback = @import("../internal/application/get_playback.zig");
const PlaybackStore = @import("../internal/index/playback_store.zig").PlaybackStore;

const body_limit = 6 * 1024;
const field_limit = 240;
const trail_limit = 1600;

/// Reports per minute this process ships; past it they are dropped, so a
/// loop against the endpoint cannot flood Logfire.
const per_minute = 120;
var window_minute = std.atomic.Value(i64).init(0);
var window_count = std.atomic.Value(u32).init(0);

/// Where the app gave up: looking up or attaching audio, the player's own
/// error, audio that never started, a seek, or the account queue. `crash` is
/// an uncaught error in the app itself, which belongs to no track; `stall` is
/// an app that stopped answering, which may have been playing nothing.
const Stage = enum { load, player, startup, seek, queue, stall, crash };

const Report = struct {
    stage: Stage,
    /// A track only its artist can play: the appview does not know it, so the report must not name it.
    onlyYou: bool = false,
    @"error": ?[]const u8 = null,
    host: ?[]const u8 = null,
    media: ?[]const u8 = null,
    platform: ?[]const u8 = null,
    version: ?[]const u8 = null,
    build: ?[]const u8 = null,
    trail: ?[]const u8 = null,
};

pub fn report(
    request: *Exchange,
    allocator: std.mem.Allocator,
    store: ?PlaybackStore,
    collection: []const u8,
    cors: response.CorsPolicy,
    io: std.Io,
    id: []const u8,
    request_id: []const u8,
) !void {
    const body = request.readBody(body_limit) catch
        return response.apiError(request, .invalid_request, request_id, cors);
    const parsed = std.json.parseFromSliceLeaky(Report, allocator, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return response.apiError(request, .invalid_request, request_id, cors),
    };
    const message = parsed.@"error" orelse return response.apiError(request, .invalid_request, request_id, cors);
    if (parsed.onlyYou and id.len > 0) return response.apiError(request, .invalid_request, request_id, cors);
    if (id.len == 0) {
        if (parsed.stage != .crash and parsed.stage != .stall and !parsed.onlyYou) return response.apiError(request, .invalid_request, request_id, cors);
    } else switch (get_playback.execute(allocator, store, collection, id)) {
        .found => {},
        .not_found, .invalid_id => return response.apiError(request, .not_found, request_id, cors),
        else => return response.apiError(request, .service_unavailable, request_id, cors),
    }
    if (!admit(std.Io.Timestamp.now(io, .real).toMilliseconds())) return response.apiError(request, .rate_limited, request_id, cors);
    const trail = try cleanTo(allocator, parsed.trail, trail_limit);
    const parts = trailParts(trail);
    const fields = .{
        .track = if (parsed.onlyYou) "only-you" else if (id.len == 0) "-" else id,
        .stage = @tagName(parsed.stage),
        .@"error" = try clean(allocator, message),
        .host = try clean(allocator, if (parsed.onlyYou) null else parsed.host),
        .media = try clean(allocator, parsed.media),
        .platform = try clean(allocator, parsed.platform),
        .version = try clean(allocator, parsed.version),
        .build = try clean(allocator, parsed.build),
        .trail = trail,
    };
    // the report also rides a span: spans reached Logfire when these warnings didn't (2026-12-21)
    logfire.span("playback problem report", fields).end();
    std.log.warn("playback problem track={s} stage={s} error=\"{s}\" host=\"{s}\" media=\"{s}\" platform=\"{s}\" version=\"{s}\" build=\"{s}\" request={s} trail_parts={d}", .{
        fields.track, fields.stage, fields.@"error", fields.host, fields.media, fields.platform, fields.version, fields.build, request_id, parts,
    });
    // Logfire cuts a record past 512 bytes out of its middle, where a slow start's step times sit, so the
    // trail ships as its own records, each short enough to arrive whole.
    var rest = trail;
    var part: usize = 1;
    while (rest.len > 0) : (part += 1) {
        const piece = trailPiece(rest);
        std.log.warn("playback problem trail request={s} part={d}/{d} \"{s}\"", .{ request_id, part, parts, piece });
        rest = rest[piece.len..];
    }
    try response.json(request, .ok, "{}", request_id, cors);
}

/// Bytes of trail per log record: with its prefix a record stays under Logfire's 512-byte message cut.
const trail_piece = 400;

fn trailPiece(rest: []const u8) []const u8 {
    if (rest.len <= trail_piece) return rest;
    var end: usize = trail_piece;
    while (end > 0 and rest[end] & 0xC0 == 0x80) end -= 1;
    return rest[0..end];
}

fn trailParts(trail: []const u8) usize {
    var rest = trail;
    var count: usize = 0;
    while (rest.len > 0) : (count += 1) rest = rest[trailPiece(rest).len..];
    return count;
}

fn admit(now_ms: i64) bool {
    const minute = @divFloor(now_ms, std.time.ms_per_min);
    if (window_minute.swap(minute, .acq_rel) != minute) window_count.store(0, .release);
    return window_count.fetchAdd(1, .acq_rel) < per_minute;
}

/// One printable line of bounded length, cut on a UTF-8 boundary (the
/// exporter's protobuf refuses broken text), so a report cannot forge log
/// lines or flood a record.
fn clean(allocator: std.mem.Allocator, value: ?[]const u8) ![]const u8 {
    return cleanTo(allocator, value, field_limit);
}

fn cleanTo(allocator: std.mem.Allocator, value: ?[]const u8, limit: usize) ![]const u8 {
    const text = value orelse return "-";
    var end = @min(text.len, limit);
    if (end < text.len) {
        while (end > 0 and text[end] & 0xC0 == 0x80) end -= 1;
    }
    const kept = text[0..end];
    const out = try allocator.dupe(u8, kept);
    for (out) |*byte| {
        if (byte.* < 0x20 or byte.* == 0x7f or byte.* == '"') byte.* = ' ';
    }
    return if (out.len == 0) "-" else out;
}

test "a report keeps one bounded printable line per field" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    try std.testing.expectEqualStrings("-", try clean(arena, null));
    try std.testing.expectEqualStrings("-", try clean(arena, ""));
    try std.testing.expectEqualStrings("a b  c", try clean(arena, "a\nb\"\tc"));
    const long: [300]u8 = @splat('x');
    try std.testing.expectEqual(@as(usize, field_limit), (try clean(arena, &long)).len);
    var accented: [field_limit + 1]u8 = @splat('x');
    @memcpy(accented[field_limit - 1 ..], "é");
    const cut = try clean(arena, &accented);
    try std.testing.expectEqual(@as(usize, field_limit - 1), cut.len);
    try std.testing.expect(std.unicode.utf8ValidateSlice(cut));
    const trail: [2000]u8 = @splat('t');
    try std.testing.expectEqual(@as(usize, trail_limit), (try cleanTo(arena, &trail, trail_limit)).len);
}

test "reports past the per-minute budget are dropped" {
    window_minute.store(0, .release);
    window_count.store(0, .release);
    var admitted: usize = 0;
    for (0..per_minute + 10) |_| {
        if (admit(60_000)) admitted += 1;
    }
    try std.testing.expectEqual(@as(usize, per_minute), admitted);
    try std.testing.expect(admit(120_000));
}

const NoTracks = struct {
    fn get(_: *anyopaque, _: std.mem.Allocator, _: []const u8) PlaybackStore.Error!?@import("../internal/domain/playback.zig").Candidate {
        return null;
    }
};

test "a report needs a known stage, an error and a known track" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var none: u8 = 0;
    const store: PlaybackStore = .{ .context = &none, .get_by_uri_fn = NoTracks.get };
    const cors: response.CorsPolicy = .{ .allowed_origins = "" };
    var buffer: [256]u8 = undefined;
    const id = try @import("../internal/identity/track_id.zig").encode(&buffer, "at://did:plc:a3vq3hjlkz2nbf67bpv5z6qs/fm.plyr.track/3n2zqt7q3v522");
    const cases = [_]struct { body: []const u8, status: u16 }{
        .{ .body = "{\"stage\":\"load\"}", .status = 400 },
        .{ .body = "{\"stage\":\"load track=x\",\"error\":\"boom\"}", .status = 400 },
        .{ .body = "{\"stage\":\"player\",\"error\":\"boom\",\"extra\":1}", .status = 404 },
        .{ .body = "{\"stage\":\"startup\",\"error\":\"slow\",\"trail\":\"-1.0s load\"}", .status = 404 },
        .{ .body = "{\"stage\":\"queue\",\"error\":\"gone\"}", .status = 404 },
        .{ .body = "{\"stage\":\"player\",\"error\":\"boom\",\"onlyYou\":true}", .status = 400 },
        .{ .body = "{\"stage\":\"stall\",\"error\":\"app busy 6.1s of 10s\"}", .status = 404 },
    };
    for (cases) |case| {
        var exchange = Exchange.initTest(arena, .POST, "/xrpc/x", &.{}, case.body);
        try report(&exchange, arena, store, "fm.plyr.track", cors, std.testing.io, id, "req_1");
        try std.testing.expectEqual(case.status, @backingInt(exchange.response.?.status));
    }
}

test "only a crash, a stall or an only-you track may come without a track" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const cors: response.CorsPolicy = .{ .allowed_origins = "" };
    window_minute.store(0, .release);
    const cases = [_]struct { body: []const u8, status: u16 }{
        .{ .body = "{\"stage\":\"crash\",\"error\":\"boom\",\"trail\":\"stack tick@1:20\"}", .status = 200 },
        .{ .body = "{\"stage\":\"stall\",\"error\":\"freeze 2000ms\"}", .status = 200 },
        .{ .body = "{\"stage\":\"player\",\"error\":\"boom\"}", .status = 400 },
        .{ .body = "{\"stage\":\"player\",\"error\":\"boom\",\"onlyYou\":true}", .status = 200 },
    };
    for (cases) |case| {
        var exchange = Exchange.initTest(arena, .POST, "/xrpc/x", &.{}, case.body);
        try report(&exchange, arena, null, "fm.plyr.track", cors, std.testing.io, "", "req_1");
        try std.testing.expectEqual(case.status, @backingInt(exchange.response.?.status));
    }
}

test "a long trail ships whole in pieces that fit one Logfire record" {
    var trail: [trail_limit]u8 = @splat('t');
    @memcpy(trail[trail_piece - 1 .. trail_piece + 1], "é");
    try std.testing.expectEqual(@as(usize, 5), trailParts(&trail));
    var rest: []const u8 = &trail;
    var total: usize = 0;
    while (rest.len > 0) {
        const piece = trailPiece(rest);
        try std.testing.expect(piece.len <= trail_piece and std.unicode.utf8ValidateSlice(piece));
        total += piece.len;
        rest = rest[piece.len..];
    }
    try std.testing.expectEqual(trail.len, total);
    try std.testing.expectEqual(@as(usize, 1), trailParts("-"));
}
