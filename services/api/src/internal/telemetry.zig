//! Logfire export for the Next backend. Without LOGFIRE_WRITE_TOKEN nothing
//! leaves the process and std.log writes to stderr as before.

const std = @import("std");
const logfire = @import("logfire");
const Role = @import("../config.zig").Role;
const client_app = @import("client_app.zig");

pub fn serviceName(role: Role) []const u8 {
    return switch (role) {
        inline else => |tag| "plyr-next-" ++ comptime hyphenated(@tagName(tag)),
    };
}

fn hyphenated(comptime name: []const u8) []const u8 {
    comptime {
        var out: [name.len]u8 = name[0..name.len].*;
        std.mem.replaceScalar(u8, &out, '_', '-');
        const final = out;
        return &final;
    }
}

pub fn configure(role: Role) void {
    _ = logfire.configure(.{
        .service_name = serviceName(role),
        .service_version = env("FLY_IMAGE_REF") orelse "dev",
        .environment = env("LOGFIRE_ENVIRONMENT") orelse "next",
    }) catch |err| std.log.err("logfire configure failed: {}", .{err});
}

pub fn shutdown() void {
    logfire.shutdown();
}

/// Prints the trace, ships the message within a bounded flush, then aborts.
pub const panicFn = logfire.panicFn;

/// Warnings and errors ship to Logfire; everything reaches stderr.
pub fn logFn(
    comptime level: std.log.Level,
    comptime scope: @EnumLiteral(),
    comptime format: []const u8,
    args: anytype,
) void {
    if (comptime shipped(level)) {
        logfire.logFn(level, scope, format, args);
    } else {
        std.log.defaultLog(level, scope, format, args);
    }
}

fn shipped(comptime level: std.log.Level) bool {
    return @backingInt(level) <= @backingInt(std.log.Level.warn);
}

/// Fly's health checks run every few seconds; they stay out of traces.
pub fn traced(path: []const u8) bool {
    return !std.mem.eql(u8, path, "/health") and !std.mem.eql(u8, path, "/ready");
}

/// The two public lists anyone can page through. A flood of them on 2026-12-22
/// slowed every read, and nothing said what was asking.
pub fn publicList(path: []const u8) bool {
    return std.mem.endsWith(u8, path, ".unspecced.listTracks") or std.mem.endsWith(u8, path, ".unspecced.getTags");
}

/// One span per HTTP request, named by method and route so identifiers in
/// the path do not split it into a span name per track.
pub const Request = struct {
    span: ?logfire.Span,

    pub fn begin(a: std.mem.Allocator, method: []const u8, target: []const u8, request_id: ?[]const u8) Request {
        const path = target[0 .. std.mem.findScalar(u8, target, '?') orelse target.len];
        if (!traced(path)) return .{ .span = null };
        const route = routeOf(a, path) catch path;
        const name = a.print("{s} {s}", .{ method, route }) catch "http request";
        const span = logfire.span(name, .{
            .@"http.request.method" = method,
            .@"http.route" = route,
            .@"url.path" = path,
        });
        if (request_id) |id| span.setAttribute("request_id", id);
        // which of several servers answered; Fly names each machine and its region
        if (env("FLY_MACHINE_ID")) |id| span.setAttribute("service.instance.id", id);
        if (env("FLY_REGION")) |region| span.setAttribute("cloud.region", region);
        // a label consumer's cursor says whether it is catching up or tailing; these queries
        // carry only public cursors and patterns
        if (std.mem.startsWith(u8, path, "/xrpc/com.atproto.label.")) {
            if (std.mem.findScalar(u8, target, '?')) |at| span.setAttribute("url.query", target[at + 1 ..]);
        }
        return .{ .span = span };
    }

    /// Who a label consumer is (Bluesky's appview, an aggregator, a test): the
    /// program it names, never its address. The privacy page says so.
    pub fn labelClient(self: *const Request, user_agent: ?[]const u8) void {
        const span = self.span orelse return;
        if (user_agent) |value| span.setAttribute("user_agent.original", value);
    }

    /// Which app asked, by name: enough to chart what people use plyr.fm with, and
    /// nothing about who they are.
    pub fn app(self: *const Request, a: std.mem.Allocator, user_agent: ?[]const u8, origin: ?[]const u8) void {
        const span = self.span orelse return;
        // the span reads its attributes when it ends
        const buffer = a.create([client_app.max_name]u8) catch return;
        const from = client_app.identify(buffer, user_agent, origin);
        span.setAttribute("client.app", from.name);
        if (from.build) |build| span.setAttribute("client.build", build);
    }

    /// What is paging a public list: its query, program and site, never its address.
    pub fn listClient(self: *const Request, target: []const u8, user_agent: ?[]const u8, origin: ?[]const u8) void {
        const span = self.span orelse return;
        if (std.mem.findScalar(u8, target, '?')) |at| span.setAttribute("url.query", target[at + 1 ..]);
        if (user_agent) |value| span.setAttribute("user_agent.original", value);
        if (origin) |value| span.setAttribute("http.request.header.origin", value);
    }

    pub fn failed(self: *const Request, err: anyerror) void {
        const span = self.span orelse return;
        span.setAttribute("error.type", @errorName(err));
    }

    pub fn end(self: *const Request, status: u16) void {
        const span = self.span orelse return;
        span.setAttribute("http.response.status_code", @as(i64, status));
        if (status >= 500) span.setStatus(.@"error", null);
        span.end();
    }
};

/// Path segments that carry an identifier become `{id}`.
pub fn routeOf(a: std.mem.Allocator, path: []const u8) ![]const u8 {
    var out: std.ArrayList(u8) = .empty;
    var segments = std.mem.splitScalar(u8, path, '/');
    var first = true;
    while (segments.next()) |segment| {
        if (!first) try out.append(a, '/');
        first = false;
        try out.appendSlice(a, if (identifier(segment)) "{id}" else segment);
    }
    return out.items;
}

fn identifier(segment: []const u8) bool {
    if (segment.len == 0) return false;
    for ([_][]const u8{ "trk_", "did:", "did%3A", "at:", "at%3A" }) |prefix| {
        if (std.mem.startsWith(u8, segment, prefix)) return true;
    }
    if (segment.len < 6) return false;
    for (segment) |c| if (std.ascii.isDigit(c)) return true;
    return false;
}

fn env(key: [:0]const u8) ?[]const u8 {
    return if (std.c.getenv(key)) |value| std.mem.span(value) else null;
}

test "each role reports under its own service name" {
    try std.testing.expectEqualStrings("plyr-next-api", serviceName(.api));
    try std.testing.expectEqualStrings("plyr-next-jams", serviceName(.jams));
    try std.testing.expectEqualStrings("plyr-next-catalog-reconciler", serviceName(.catalog_reconciler));
}

test "routes keep their shape and drop identifiers" {
    const a = std.testing.allocator;
    var arena = std.heap.ArenaAllocator.init(a);
    defer arena.deinit();
    const cases = .{
        .{ "/v1/tracks/trk_YXQ6Ly9kaWQ6cGxj/playback", "/v1/tracks/{id}/playback" },
        .{ "/v1/actors/did:plc:xbtmt2zjwlrfegqvch7fboei/tracks", "/v1/actors/{id}/tracks" },
        .{ "/v1/uploads/0a1b2c3d4e5f6071/12345678-1234-4123-8123-123456789abc/retry-processing", "/v1/uploads/{id}/{id}/retry-processing" },
        .{ "/v1/tracks", "/v1/tracks" },
        .{ "/", "/" },
    };
    inline for (cases) |case| try std.testing.expectEqualStrings(case[1], try routeOf(arena.allocator(), case[0]));
}

test "health checks stay out of traces" {
    try std.testing.expect(!traced("/health"));
    try std.testing.expect(!traced("/ready"));
    try std.testing.expect(traced("/v1/uploads/authorize"));
}

test "only warnings and errors ship as log records" {
    comptime {
        std.debug.assert(shipped(.err));
        std.debug.assert(shipped(.warn));
        std.debug.assert(!shipped(.info));
        std.debug.assert(!shipped(.debug));
    }
}
