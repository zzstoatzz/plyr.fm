//! `com.atproto.label.subscribeLabels`: next's labels as a websocket stream,
//! which is how Bluesky's appview and other consumers follow a labeler.
//!
//! One hub thread serves every subscriber. Each poll it reads the labels past
//! each subscriber's seq and writes them as `#labels` frames, one label per
//! frame, in seq order. Only labels signed as the current labeler DID are
//! sent: when the DID changes (moderation.plyr.fm taking over from
//! did:web:api.next.plyr.fm), the old ones are under another src and a key
//! that DID no longer publishes.
//!
//! No cursor replays every label from the start: Bluesky's appview has
//! connected without one after an outage or a move and would otherwise never
//! see the labels already issued (atproto discussion #3915), and the whole
//! stream is small. A cursor replays everything after it; one past the newest
//! label gets `FutureCursor` and the connection closes, as the spec asks.

const std = @import("std");
const httpz = @import("httpz");
const websocket = httpz.websocket;
const zat = @import("zat");
const query = @import("../internal/http/query.zig");
const pg = @import("pg");
const labels = @import("../internal/moderation/postgres_labels.zig");
const Labeler = @import("../internal/moderation/labeler.zig").Labeler;

const log = std.log.scoped(.label_stream);

pub const path = "/xrpc/com.atproto.label.subscribeLabels";
const poll_ms = 2_000;
const page_limit = 100;
const max_subscribers = 64;
/// a subscriber that stops reading is dropped rather than holding the hub
const write_timeout_ms = 10_000;

pub const Hub = struct {
    io: std.Io,
    allocator: std.mem.Allocator,
    pool: *pg.Pool,
    /// the labeler DID; only its labels are streamed
    src: []const u8,
    mutex: std.Io.Mutex = .init,
    subscribers: std.ArrayList(*Subscriber) = .empty,

    pub fn spawn(self: *Hub) !void {
        const thread = try std.Thread.spawn(.{}, run, .{self});
        thread.detach();
    }

    fn run(self: *Hub) void {
        log.info("label stream serving {s}", .{self.src});
        while (true) {
            self.io.sleep(std.Io.Duration.fromMilliseconds(poll_ms), .awake) catch {};
            self.poll();
        }
    }

    fn add(self: *Hub, subscriber: *Subscriber) !void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        if (self.subscribers.items.len >= max_subscribers) return error.TooManySubscribers;
        try self.subscribers.append(self.allocator, subscriber);
    }

    /// Called from the connection's close, before its memory goes; the lock
    /// waits out any write the hub has in flight to it.
    fn remove(self: *Hub, subscriber: *Subscriber) void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        for (self.subscribers.items, 0..) |item, i| {
            if (item == subscriber) {
                _ = self.subscribers.swapRemove(i);
                return;
            }
        }
    }

    fn poll(self: *Hub) void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        for (self.subscribers.items) |subscriber| {
            if (subscriber.dropped) continue;
            self.deliver(subscriber) catch |err| switch (err) {
                // the database is down: try again next poll
                error.Unavailable => return,
                else => {
                    log.info("dropping a label subscriber: {}", .{err});
                    subscriber.drop();
                },
            };
        }
    }

    fn deliver(self: *Hub, subscriber: *Subscriber) !void {
        while (true) {
            var arena_state = std.heap.ArenaAllocator.init(self.allocator);
            defer arena_state.deinit();
            const arena = arena_state.allocator();
            const page = try labels.after(self.pool, arena, self.src, subscriber.cursor, page_limit);
            for (page) |label| {
                const frame = try encodeLabel(arena, label);
                try subscriber.conn.writeBin(frame);
                subscriber.cursor = label.seq;
            }
            if (page.len < page_limit) return;
        }
    }
};

fn encodeLabel(allocator: std.mem.Allocator, label: anytype) ![]u8 {
    const one = [_]zat.Label{.{
        .src = label.src,
        .uri = label.uri,
        .cid = label.cid,
        .val = label.val,
        .neg = label.neg,
        .cts = label.cts,
        .exp = label.exp,
        .sig = label.sig,
    }};
    return zat.labels.encodeFrame(allocator, .{ .labels = .{ .seq = label.seq, .labels = &one } });
}

/// Starts the stream for `labeler`, and first signs as it every active label
/// it has not (a new LABELER_DID starts with all of them; see
/// postgres_labels.reissue). `hub` must outlive the server.
pub fn start(hub: *?Hub, io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, labeler: *const Labeler) !void {
    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const now_ms = std.Io.Timestamp.now(io, .real).toMilliseconds();
    if (labels.reissue(pool, arena_state.allocator(), labeler, now_ms)) |count| {
        if (count > 0) log.info("signed {d} active labels as {s}", .{ count, labeler.did });
    } else |err| log.warn("label re-issue failed, retried next boot: {}", .{err});
    hub.* = .{ .io = io, .allocator = allocator, .pool = pool, .src = labeler.did };
    try hub.*.?.spawn();
}

pub const Context = struct {
    hub: *Hub,
    cursor: i64,
    /// the cursor is past the newest label: say so and close
    future: bool,
};

/// One websocket connection; httpz owns it and calls `close` when it ends.
pub const Subscriber = struct {
    hub: *Hub,
    conn: *websocket.Conn,
    cursor: i64,
    future: bool,
    dropped: bool = false,

    pub fn init(conn: *websocket.Conn, ctx: Context) !Subscriber {
        conn.writeTimeout(write_timeout_ms) catch {};
        return .{ .hub = ctx.hub, .conn = conn, .cursor = ctx.cursor, .future = ctx.future };
    }

    pub fn afterInit(self: *Subscriber) !void {
        if (self.future) {
            var buffer: [1024]u8 = undefined;
            var fba = std.heap.FixedBufferAllocator.init(&buffer);
            const frame = try zat.labels.encodeFrame(fba.allocator(), .{ .err = .{
                .name = "FutureCursor",
                .message = "cursor is past the newest label",
            } });
            self.conn.writeBin(frame) catch {};
            self.conn.close(.{}) catch {};
            return;
        }
        try self.hub.add(self);
    }

    /// consumers send nothing on this stream
    pub fn clientMessage(_: *Subscriber, _: []const u8) !void {}

    pub fn close(self: *Subscriber) void {
        self.hub.remove(self);
    }

    /// From the hub thread, which does not own the socket: wake the reader so
    /// the connection unwinds through its own cleanup.
    fn drop(self: *Subscriber) void {
        self.dropped = true;
        self.conn.interruptRead();
    }
};

/// Upgrades a GET to the stream. False means the request was answered over
/// HTTP instead (no labeler, a bad cursor, or not a websocket request).
pub fn upgrade(hub: ?*Hub, req: *httpz.Request, res: *httpz.Response) !void {
    const stream_hub = hub orelse return refuse(res, 501, "MethodNotImplemented", "this server runs no labeler");
    const requested = parseCursor(req.arena, req.url.raw) catch
        return refuse(res, 400, "InvalidRequest", "cursor is a non-negative number");
    const newest = labels.head(stream_hub.pool, stream_hub.src) catch
        return refuse(res, 503, "ServiceUnavailable", "labels are temporarily unavailable");
    const ctx: Context = .{
        .hub = stream_hub,
        .cursor = requested orelse 0,
        .future = if (requested) |cursor| cursor > newest else false,
    };
    if (!try httpz.upgradeWebsocket(Subscriber, req, res, ctx))
        return refuse(res, 400, "InvalidRequest", "subscribeLabels is a websocket stream");
}

fn refuse(res: *httpz.Response, status: u16, comptime name: []const u8, comptime message: []const u8) void {
    res.status = status;
    res.header("content-type", "application/json; charset=utf-8");
    res.body = "{\"error\":\"" ++ name ++ "\",\"message\":\"" ++ message ++ "\"}";
}

fn parseCursor(allocator: std.mem.Allocator, target: []const u8) !?i64 {
    var cursor: ?i64 = null;
    var it = query.Iterator.init(allocator, target);
    while (try it.next()) |pair| {
        if (!std.mem.eql(u8, pair.name, "cursor")) continue;
        const value = try query.parseDecimal(i64, pair.value);
        if (value < 0) return error.InvalidQuery;
        cursor = value;
    }
    return cursor;
}

test "a stream frame carries one signed label at its seq" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const sig: [64]u8 = @splat(7);
    const frame = try encodeLabel(arena, .{
        .seq = 100_001,
        .src = "did:plc:xnk7t5cvnnvzkmbf7wpss527",
        .uri = "at://did:plc:a/fm.plyr.track/1",
        .cid = @as(?[]const u8, null),
        .val = "copyright-violation",
        .neg = false,
        .cts = "2026-11-29T00:00:00.000Z",
        .exp = @as(?[]const u8, null),
        .sig = @as([]const u8, &sig),
    });
    const event = try zat.labels.decodeFrame(arena, frame);
    try std.testing.expectEqual(@as(i64, 100_001), event.labels.seq);
    try std.testing.expectEqualStrings("copyright-violation", event.labels.labels[0].val);
    try std.testing.expectEqualSlices(u8, &sig, event.labels.labels[0].sig.?);
}

test "the cursor is optional and never negative" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    try std.testing.expectEqual(@as(?i64, null), try parseCursor(arena, path));
    try std.testing.expectEqual(@as(?i64, 750), try parseCursor(arena, path ++ "?cursor=750"));
    try std.testing.expectError(error.InvalidCharacter, parseCursor(arena, path ++ "?cursor=-1"));
}
