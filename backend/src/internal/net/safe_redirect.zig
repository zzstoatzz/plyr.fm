//! Follow an untrusted server's redirects without dialing an unvetted address.
//!
//! zttp never moves a pinned connection (`safe_endpoint`) to another host, so a
//! 3xx from a PDS is a dead end. Bluesky's hosts answer `getBlob` with a 307 to
//! a presigned blob-store URL. This surfaces each 3xx, vets the Location's host
//! the same way as the first, and dials it pinned: https only, a few hops.

const std = @import("std");
const zat = @import("zat");
const safe_endpoint = @import("safe_endpoint.zig");

pub const max_hops = 3;

pub const Error = error{ TooManyRedirects, RedirectLocationInvalid };

/// `options.url` fetched over `endpoint` (already vetted), following up to
/// `max_hops` redirects. `options` must not set `on_redirect`,
/// `resolved_connection` or `capture_headers`; they are this function's.
pub fn fetch(
    io: std.Io,
    allocator: std.mem.Allocator,
    transport: *zat.HttpTransport,
    endpoint: safe_endpoint.Endpoint,
    options: zat.HttpTransport.FetchOptions,
) !zat.HttpTransport.FetchResult {
    std.debug.assert(options.resolved_connection == null and options.capture_headers.len == 0);
    var url: []u8 = try allocator.dupe(u8, options.url);
    defer allocator.free(url);
    var hop_endpoint: ?safe_endpoint.Endpoint = null;
    defer if (hop_endpoint) |value| value.deinit(allocator);

    var hop: usize = 0;
    while (true) : (hop += 1) {
        var request = options;
        request.url = url;
        request.on_redirect = .surface;
        request.capture_headers = &.{"location"};
        request.resolved_connection = (hop_endpoint orelse endpoint).connection();
        var result = try transport.fetch(request);
        if (result.status.class() != .redirect) {
            result.headers.deinit(transport.allocator);
            return result;
        }
        defer result.deinit(transport.allocator);
        if (hop >= max_hops) return error.TooManyRedirects;

        const location = result.headers.get("location") orelse return error.RedirectLocationInvalid;
        const next = try target(allocator, url, location);
        errdefer allocator.free(next.url);
        defer allocator.free(next.origin);
        const vetted = try safe_endpoint.resolve(io, allocator, next.origin);
        if (hop_endpoint) |value| value.deinit(allocator);
        hop_endpoint = vetted;
        allocator.free(url);
        url = next.url;
    }
}

pub const Target = struct {
    url: []u8,
    /// `https://host[:port]`, for `safe_endpoint.resolve`
    origin: []u8,
};

/// `location` resolved against `from`: an absolute https URL or a path on the
/// same origin. No userinfo, no scheme downgrade. Caller frees both fields.
pub fn target(allocator: std.mem.Allocator, from: []const u8, location: []const u8) !Target {
    const absolute = if (std.mem.startsWith(u8, location, "/") and !std.mem.startsWith(u8, location, "//")) joined: {
        const base = try origin(allocator, from);
        defer allocator.free(base);
        break :joined try std.mem.concat(allocator, u8, &.{ base, location });
    } else try allocator.dupe(u8, location);
    errdefer allocator.free(absolute);
    return .{ .url = absolute, .origin = try origin(allocator, absolute) };
}

fn origin(allocator: std.mem.Allocator, url: []const u8) ![]u8 {
    const uri = std.Uri.parse(url) catch return error.RedirectLocationInvalid;
    if (!std.ascii.eqlIgnoreCase(uri.scheme, "https") or uri.user != null or uri.password != null)
        return error.RedirectLocationInvalid;
    const host = switch (uri.host orelse return error.RedirectLocationInvalid) {
        .raw => |value| value,
        .percent_encoded => |value| if (std.mem.indexOfScalar(u8, value, '%') == null) value else return error.RedirectLocationInvalid,
    };
    if (host.len == 0) return error.RedirectLocationInvalid;
    return if (uri.port) |port|
        std.fmt.allocPrint(allocator, "https://{s}:{d}", .{ host, port })
    else
        std.fmt.allocPrint(allocator, "https://{s}", .{host});
}

test "a redirect to a presigned blob store keeps its query and vets its host" {
    const a = std.testing.allocator;
    const t = try target(a, "https://puffball.us-east.host.bsky.network/xrpc/com.atproto.sync.getBlob?did=x&cid=y", "https://bucket.r2.cloudflarestorage.com/blocks/did%3Aplc%3Ax/y?X-Amz-Expires=60&X-Amz-Signature=abc");
    defer a.free(t.url);
    defer a.free(t.origin);
    try std.testing.expectEqualStrings("https://bucket.r2.cloudflarestorage.com/blocks/did%3Aplc%3Ax/y?X-Amz-Expires=60&X-Amz-Signature=abc", t.url);
    try std.testing.expectEqualStrings("https://bucket.r2.cloudflarestorage.com", t.origin);
}

test "a path redirect stays on the same origin" {
    const a = std.testing.allocator;
    const t = try target(a, "https://pds.example:8443/xrpc/com.atproto.sync.getBlob?cid=y", "/blobs/y");
    defer a.free(t.url);
    defer a.free(t.origin);
    try std.testing.expectEqualStrings("https://pds.example:8443/blobs/y", t.url);
    try std.testing.expectEqualStrings("https://pds.example:8443", t.origin);
}

test "redirects off https, with userinfo, or protocol-relative are refused" {
    const from = "https://pds.example/xrpc/com.atproto.sync.getBlob";
    for ([_][]const u8{ "http://blobs.example/y", "https://user@blobs.example/y", "//blobs.example/y", "blobs/y", "ftp://x/y" }) |location|
        try std.testing.expectError(error.RedirectLocationInvalid, target(std.testing.allocator, from, location));
}
