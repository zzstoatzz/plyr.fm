//! The versions of a track, listed for its artist, each with an address that
//! plays it for a while. That address is the only way to hear a replaced one:
//! its public address is closed (delivery/served_files.zig).

const std = @import("std");
const logfire = @import("logfire");
const service_auth = @import("../atproto/service_auth.zig");
const admission = @import("admission.zig");
const store_module = @import("../delivery/postgres_track_versions.zig");

/// Long enough to hear the longest upload through; players read it in pieces.
const playable_seconds = 6 * 60 * 60;

pub const Request = struct { serviceToken: []const u8, recordUri: []const u8 };

/// services/audio/src/versions.ts checks it.
pub const Claim = struct {
    version: u8 = 2,
    purpose: []const u8 = "track-version",
    file: []const u8,
    expiresAt: i64,
};

const Listed = struct {
    id: i64,
    current: bool,
    since: ?i64,
    /// plays it, for its artist
    url: []const u8,
    audioUrl: ?[]const u8,
    blobCid: ?[]const u8,
    contentType: ?[]const u8,
    fileType: ?[]const u8,
    durationSeconds: ?i64,
    sizeBytes: ?i64,
};

pub fn authorize(a: std.mem.Allocator, io: std.Io, settings: admission.Settings, store: store_module.PostgresTrackVersions, body: []const u8) ![]const u8 {
    const span = logfire.span("track.versions", .{});
    defer span.end();
    return authorizeTraced(span, a, io, settings, store, body) catch |err| {
        span.recordError(err);
        return err;
    };
}

fn authorizeTraced(span: logfire.Span, a: std.mem.Allocator, io: std.Io, settings: admission.Settings, store: store_module.PostgresTrackVersions, body: []const u8) ![]const u8 {
    const request = std.json.parseFromSliceLeaky(Request, a, body, .{}) catch return error.InvalidUpload;
    span.setAttribute("track.record_uri", request.recordUri);
    const owner = (try service_auth.verifyResolved(a, io, request.serviceToken, settings.identity)).issuer;
    span.setAttribute("track.owner_did", owner);
    _ = try admission.recordKey(request.recordUri, owner, settings.track_collection);
    const kept = try store.list(a, owner, request.recordUri);
    span.setAttribute("track.versions", kept.versions.len);
    return render(a, settings, kept, (std.Io.Timestamp.now(io, .real).toSeconds() + playable_seconds) * 1000);
}

fn render(a: std.mem.Allocator, settings: admission.Settings, kept: store_module.Listed, expires_at: i64) ![]const u8 {
    const versions = try a.alloc(Listed, kept.versions.len);
    for (versions, kept.versions) |*listed, version| listed.* = .{
        .id = version.id,
        .current = version.current,
        .since = version.since,
        .url = try a.print("{s}/v1/versions/{s}", .{ settings.base_url, try admission.sign(a, Claim{ .file = version.file, .expiresAt = expires_at }, settings.secret) }),
        .audioUrl = version.audio_url,
        .blobCid = version.blob_cid,
        .contentType = version.media_type,
        .fileType = version.file_type,
        .durationSeconds = version.duration_seconds,
        .sizeBytes = version.size_bytes,
    };
    return std.json.Stringify.valueAlloc(a, .{ .versions = versions, .usedBytes = kept.used_bytes, .roomBytes = store_module.room_bytes }, .{});
}

test {
    _ = store_module;
}

test "a version is handed out as an address that says which file and until when" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const text = try render(a, .{ .base_url = "https://audio.example", .secret = "0123456789abcdef0123456789abcdef", .track_collection = "c", .identity = undefined }, .{
        .used_bytes = 5,
        .versions = &.{.{ .id = 1, .current = false, .since = 2, .file = "audio/x", .audio_url = null, .blob_cid = "x", .media_type = "audio/flac", .file_type = "flac", .duration_seconds = 3, .size_bytes = 5 }},
    }, 99);
    const Answer = struct { versions: []const Listed, usedBytes: i64, roomBytes: i64 };
    const answer = try std.json.parseFromSliceLeaky(Answer, a, text, .{});
    try std.testing.expectEqual(store_module.room_bytes, answer.roomBytes);
    const prefix = "https://audio.example/v1/versions/";
    try std.testing.expect(std.mem.startsWith(u8, answer.versions[0].url, prefix));
    var token = std.mem.splitScalar(u8, answer.versions[0].url[prefix.len..], '.');
    var claim: [256]u8 = undefined;
    const payload = token.next().?;
    const length = try std.base64.url_safe_no_pad.Decoder.calcSizeForSlice(payload);
    try std.base64.url_safe_no_pad.Decoder.decode(claim[0..length], payload);
    try std.testing.expectEqualStrings("{\"version\":2,\"purpose\":\"track-version\",\"file\":\"audio/x\",\"expiresAt\":99}", claim[0..length]);
}
