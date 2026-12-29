//! The API's HTTP listener. httpz owns sockets, parsing, timeouts and the
//! handler pool; everything past that is an `Exchange` handed to the router.

const std = @import("std");
const httpz = @import("httpz");
const router = @import("api/router.zig");
const exchange = @import("api/exchange.zig");
const telemetry = @import("internal/telemetry.zig");
const label_stream = @import("api/label_stream.zig");

const Io = std.Io;

pub const Limits = struct {
    /// open connections, idle or not
    max_connections: u16,
    /// threads running handlers; a records/await call holds one for up to 10s
    handler_threads: u16,
    /// seconds a connection has to send one complete request
    request_timeout_s: u32,
    /// seconds an idle keep-alive connection is kept
    keepalive_timeout_s: u32,
    /// Bound on any request body. Handlers apply their own, tighter limit so
    /// an oversized body still gets the API's error envelope.
    max_body_bytes: usize = 1024 * 1024,
};

var request_sequence = std.atomic.Value(u64).init(0);

const Handler = struct {
    app: router.App,
    labels: ?*label_stream.Hub,

    /// Threads of their own for requests that must not wait on, or hold up,
    /// everything else.
    const Lane = enum {
        /// answered from memory, so they go on while every other thread waits
        /// for the database
        memory,
        /// spend their time waiting, up to 10s, or on a query that takes seconds
        waiting,

        const threads = std.enums.EnumArray(Lane, u16).init(.{ .memory = 8, .waiting = 16 });

        fn of(path: []const u8) ?Lane {
            if (std.mem.eql(u8, path, "/health") or std.mem.startsWith(u8, path, "/radio/")) return .memory;
            const name = path[if (std.mem.findScalarLast(u8, path, '.')) |dot| dot + 1 else 0..];
            for ([_][]const u8{ "getRadioState", "getRadioStations" }) |known| if (std.mem.eql(u8, name, known)) return .memory;
            for ([_][]const u8{ "awaitRecord", "getTrackMentions", "getTrackMentionAccounts", "getTrackMentionRecords", "getStatsOverview", "getStatsPeople" }) |known|
                if (std.mem.eql(u8, name, known)) return .waiting;
            return null;
        }
    };

    pub fn lane(_: *Handler, req: *const httpz.Request) ?usize {
        return @backingInt(Lane.of(req.url.path) orelse return null);
    }

    /// the one websocket the API serves: subscribeLabels
    pub const WebsocketHandler = label_stream.Subscriber;

    pub fn handle(self: *Handler, req: *httpz.Request, res: *httpz.Response) void {
        var request_id_buffer: [64]u8 = undefined;
        const request_id = makeRequestId(self.app.io, &request_id_buffer) catch "req_unavailable";
        const traced = telemetry.Request.begin(req.arena, @tagName(req.method), req.url.raw, request_id);
        defer traced.end(res.status);
        traced.app(req.arena, req.header("user-agent"), req.header("origin"));
        if (std.mem.startsWith(u8, req.url.path, "/xrpc/com.atproto.label."))
            traced.labelClient(req.header("user-agent"));
        if (telemetry.publicList(req.url.path))
            traced.listClient(req.url.raw, req.header("user-agent"), req.header("origin"));
        if (req.method == .GET and std.mem.eql(u8, req.url.path, label_stream.path)) {
            label_stream.upgrade(self.labels, req, res) catch |err| {
                std.log.err("request {s} failed: {}", .{ request_id, err });
                res.status = 500;
                res.body = "";
                res.keepalive = false;
            };
            return;
        }
        serve(self.app, req, res, request_id) catch |err| {
            std.log.err("request {s} failed: {}", .{ request_id, err });
            res.status = 500;
            res.body = "";
            res.keepalive = false;
        };
    }
};

fn serve(app: router.App, req: *httpz.Request, res: *httpz.Response, request_id: []const u8) !void {
    var headers: std.ArrayList(exchange.Header) = .empty;
    var iterator = req.headers.iterator();
    while (iterator.next()) |kv| try headers.append(req.arena, .{ .name = kv.key, .value = kv.value });

    var ex: exchange.Exchange = .{
        .method = method(req.method),
        .target = req.url.raw,
        .headers = headers.items,
        .body = req.body() orelse "",
        .arena = req.arena,
    };
    try router.handle(&ex, req.arena, app, request_id);

    const response = ex.response orelse return error.NoResponse;
    res.status = @backingInt(response.status);
    for (response.headers) |h| res.header(h.name, h.value);
    if (ex.method == .HEAD) {
        // a HEAD response carries no content; close so a client that sent a
        // body with it cannot desynchronize the connection
        res.body = "";
        res.keepalive = false;
    } else {
        res.body = response.body;
    }
}

fn method(m: httpz.Method) exchange.Method {
    return switch (m) {
        inline else => |tag| @field(exchange.Method, @tagName(tag)),
    };
}

pub fn run(io: Io, port: u16, limits: Limits, app: router.App) !void {
    // subscribeLabels, for whoever follows next's labeler
    var label_hub: ?label_stream.Hub = null;
    if (app.moderation_log) |log| if (log.labeler) |labeler|
        try label_stream.start(&label_hub, io, std.heap.smp_allocator, log.pool, labeler);
    var handler: Handler = .{ .app = app, .labels = if (label_hub) |*hub| hub else null };
    var server = try httpz.Server(*Handler).init(io, std.heap.smp_allocator, .{
        .address = .all(port),
        .workers = .{ .max_conn = limits.max_connections },
        .thread_pool = .{
            .count = limits.handler_threads,
            .lanes = &.{ .{ .count = Handler.Lane.threads.get(.memory) }, .{ .count = Handler.Lane.threads.get(.waiting) } },
        },
        // buffer_size bounds the whole request line and headers. Suggestions name up to 80 records, about 7 KB.
        .request = .{ .max_body_size = limits.max_body_bytes, .buffer_size = 16 * 1024 },
        .timeout = .{
            .request = limits.request_timeout_s,
            .keepalive = limits.keepalive_timeout_s,
            // a client that stops reading its answer lets go of the thread
            .send = 10,
        },
    }, &handler);
    defer server.deinit();

    std.log.info("plyr api listening on port {d} (connections: {d}, handlers: {d})", .{
        port, limits.max_connections, limits.handler_threads,
    });
    try server.listen();
}

fn makeRequestId(io: Io, buffer: []u8) ![]const u8 {
    const timestamp = Io.Timestamp.now(io, .real).toMicroseconds();
    const sequence = request_sequence.fetchAdd(1, .monotonic);
    return std.mem.print(buffer, "req_{x}_{x}", .{ timestamp, sequence });
}

test {
    _ = label_stream;
}

test "radio and long waits run on threads of their own" {
    try std.testing.expectEqual(.memory, Handler.Lane.of("/health").?);
    try std.testing.expectEqual(.memory, Handler.Lane.of("/xrpc/fm.plyr.unspecced.getRadioState").?);
    try std.testing.expectEqual(.waiting, Handler.Lane.of("/xrpc/fm.plyr.unspecced.awaitRecord").?);
    for ([_][]const u8{ "/", "/ready", "/xrpc/fm.plyr.unspecced.getTrack", "/xrpc/fm.plyr.unspecced.recordPlay" }) |path|
        try std.testing.expect(Handler.Lane.of(path) == null);
}

test "every httpz method maps to an exchange method of the same name" {
    inline for (comptime std.enums.values(httpz.Method)) |tag| {
        try std.testing.expectEqualStrings(@tagName(tag), @tagName(method(tag)));
    }
}
