//! A listener's app says a play failed on the device. The API cannot see that
//! failure (the audio comes from a media origin, the error from the phone's
//! player), so the app reports it here and it ships to Logfire as a warning.
//! Only what explains the failure is kept: the track, where the app stopped,
//! the player's message, the audio host and the app build. No account, no
//! full URL (signed URLs carry secrets), no listener ID.

const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");

const body_limit = 4 * 1024;
const field_limit = 240;

const Report = struct {
    stage: ?[]const u8 = null,
    @"error": ?[]const u8 = null,
    host: ?[]const u8 = null,
    media: ?[]const u8 = null,
    platform: ?[]const u8 = null,
    version: ?[]const u8 = null,
    build: ?[]const u8 = null,
};

pub fn report(
    request: *Exchange,
    allocator: std.mem.Allocator,
    cors: response.CorsPolicy,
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
    std.log.warn("playback problem track={s} stage={s} error=\"{s}\" host={s} media={s} platform={s} version={s} build={s} request={s}", .{
        id,
        try clean(allocator, parsed.stage),
        try clean(allocator, message),
        try clean(allocator, parsed.host),
        try clean(allocator, parsed.media),
        try clean(allocator, parsed.platform),
        try clean(allocator, parsed.version),
        try clean(allocator, parsed.build),
        request_id,
    });
    try response.json(request, .ok, "{}", request_id, cors);
}

/// One printable line of bounded length, so a report cannot forge log lines
/// or flood a record.
fn clean(allocator: std.mem.Allocator, value: ?[]const u8) ![]const u8 {
    const text = value orelse return "-";
    const kept = text[0..@min(text.len, field_limit)];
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
}

test "a report without an error message is refused" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var refused = Exchange.initTest(arena, .POST, "/xrpc/x", &.{}, "{\"stage\":\"load\"}");
    try report(&refused, arena, .{ .allowed_origins = "" }, "trk_a", "req_1");
    try std.testing.expectEqual(@as(u16, 400), @backingInt(refused.response.?.status));
    var accepted = Exchange.initTest(arena, .POST, "/xrpc/x", &.{}, "{\"stage\":\"player\",\"error\":\"boom\",\"host\":\"audio.plyr.fm\",\"extra\":1}");
    try report(&accepted, arena, .{ .allowed_origins = "" }, "trk_a", "req_2");
    try std.testing.expectEqual(@as(u16, 200), @backingInt(accepted.response.?.status));
}
