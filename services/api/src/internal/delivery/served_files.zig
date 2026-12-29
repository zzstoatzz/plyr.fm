//! Which stored files plyr.fm serves.
//!
//! Public tracks play from files plyr.fm holds under the audio's own CID, or
//! under the upload it came from, or the name the first plyr.fm gave it. Once no public track uses a file (deleted,
//! shared with fewer people, or its account gone) the audio worker is told to
//! stop serving it, and to start again when a public track names it. The bytes
//! are never touched, so both directions are one small write.
//!
//! A file can be behind several tracks, by different artists, so what counts is
//! every track that ever named it in public (`plyr_catalog.track_files`, kept by
//! a trigger on the track projection). Each must be known not to be public: a
//! record this index doesn't have is not proof of anything, and leaves the file up.
//!
//! The order of writes keeps a public track from being handed out with a file
//! that isn't served. Closing says so in `closed_files` first and tells the
//! worker second; opening tells the worker first. In between, the track reads as
//! `preparing` (postgres_mirror_store.zig, `awaitingCopy`). One server handles a
//! file at a time, and every decision carries a turn, so one that arrives late
//! at the worker is refused.

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");
const blob_mirror = @import("blob_mirror.zig");
const pinned_tls = @import("../net/pinned_tls.zig");
const store_module = @import("postgres_served_files_store.zig");
const Wake = @import("wake.zig").Wake;

const log = std.log.scoped(.served_files);

const user_agent = "plyr.fm-zig-served-files/0.1 (+https://plyr.fm)";
const batch_size: u32 = 20;
/// ingest wakes this for each track change; the sweep finds accounts that came
/// or went, retries, and anything a missed wake left behind
const sweep_ms: i64 = 30_000;

var woken: Wake = .{};

/// Called by ingest after it projects a track change.
pub fn wake() void {
    woken.call();
}

/// Runs on a detached thread beside the ingester, with the mirror's settings.
pub fn spawnBeside(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool) void {
    const settings = blob_mirror.Settings.fromEnvironment() orelse {
        log.info("MIRROR_BASE_URL / MIRROR_UPLOAD_TOKEN not set; every stored file stays served", .{});
        return;
    };
    settings.validate() catch |err| {
        log.err("every stored file stays served, invalid settings: {}", .{err});
        return;
    };
    const thread = std.Thread.spawn(.{}, backgroundMain, .{ io, allocator, pool, settings }) catch |err| {
        log.err("every stored file stays served, thread spawn failed: {}", .{err});
        return;
    };
    thread.detach();
}

fn backgroundMain(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, settings: blob_mirror.Settings) void {
    run(io, allocator, pool, settings) catch |err| log.err("served files stopped: {}", .{err});
}

fn run(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, settings: blob_mirror.Settings) !void {
    var transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent);
    defer transport.deinit();
    var worker: AudioWorker = .{ .io = io, .allocator = allocator, .settings = settings, .transport = &transport };
    const store: store_module.PostgresServedFilesStore = .{ .pool = pool };
    while (true) {
        const changed = batch(io, allocator, store, worker.audio()) catch |err| blk: {
            log.err("served files batch failed: {}", .{err});
            break :blk 0;
        };
        if (changed == 0) try woken.idle(io, sweep_ms);
    }
}

/// Returns how many files changed.
fn batch(io: std.Io, allocator: std.mem.Allocator, store: store_module.PostgresServedFilesStore, audio: store_module.Audio) !usize {
    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    var changed: usize = 0;
    for (try store.due(arena.allocator(), try nowMicros(io), batch_size)) |file| {
        switch (try store.settle(file, try nowMicros(io), audio)) {
            .opened => log.info("serving {s} again", .{file}),
            .closed => log.info("stopped serving {s}", .{file}),
            .failed, .unchanged => continue,
        }
        changed += 1;
    }
    return changed;
}

const AudioWorker = struct {
    io: std.Io,
    allocator: std.mem.Allocator,
    settings: blob_mirror.Settings,
    transport: *zat.HttpTransport,

    fn audio(self: *AudioWorker) store_module.Audio {
        return .{ .context = self, .set_served_fn = setServed };
    }

    /// Asked twice: the first ask after sitting idle can land on a connection
    /// the worker already closed. The turn makes a repeat harmless.
    fn setServed(context: *anyopaque, file: []const u8, served: bool, turn: i64) anyerror!void {
        const self: *AudioWorker = @ptrCast(@alignCast(context));
        self.ask(file, served, turn) catch |err| switch (err) {
            error.WorkerUnavailable => try self.ask(file, served, turn),
            else => return err,
        };
    }

    fn ask(self: *AudioWorker, file: []const u8, served: bool, turn: i64) !void {
        try pinned_tls.prepare(self.io, self.transport);
        const url = try self.allocator.print("{s}/v1/served/{s}", .{ self.settings.base_url, file });
        defer self.allocator.free(url);
        const auth = try self.allocator.print("Bearer {s}", .{self.settings.upload_token});
        defer self.allocator.free(auth);
        var body_buffer: [64]u8 = undefined;
        const body = try std.mem.print(&body_buffer, "{{\"served\":{},\"turn\":{d}}}", .{ served, turn });
        var result = self.transport.fetch(.{
            .url = url,
            .method = .PUT,
            .payload = body,
            .content_type = "application/json",
            .authorization = auth,
            .max_response_size = 4096,
            .on_redirect = .refuse,
            .deadline_ns = 15 * std.time.ns_per_s,
        }) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            else => {
                log.warn("asking about {s}: {s}", .{ file, @errorName(err) });
                return error.WorkerUnavailable;
            },
        };
        defer result.deinit(self.transport.allocator);
        if (result.status != .ok) {
            log.warn("asking about {s}: {d}", .{ file, @backingInt(result.status) });
            return error.WorkerRefused;
        }
    }
};

fn nowMicros(io: std.Io) !i64 {
    const nanoseconds = std.Io.Timestamp.now(io, .real).nanoseconds;
    if (nanoseconds < 0) return error.InvalidSystemClock;
    return std.math.cast(i64, @divFloor(nanoseconds, 1000)) orelse error.InvalidSystemClock;
}

test {
    _ = store_module;
}

test "the worker is asked by file, with the decision and its turn" {
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();

    const Server = struct {
        listener: std.Io.net.Server,
        received: [1024]u8 = undefined,
        length: usize = 0,

        fn serve(self: *@This(), server_io: std.Io) !void {
            const stream = try self.listener.accept(server_io);
            defer stream.close(server_io);
            var read_buffer: [1024]u8 = undefined;
            var reader = stream.reader(server_io, &read_buffer);
            while (std.mem.find(u8, self.received[0..self.length], "}") == null) {
                self.received[self.length] = try reader.interface.takeByte();
                self.length += 1;
            }
            var write_buffer: [128]u8 = undefined;
            var writer = stream.writer(server_io, &write_buffer);
            try writer.interface.writeAll("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nno");
            try writer.interface.flush();
        }
    };
    var address = try std.Io.net.IpAddress.parse("127.0.0.1", 0);
    var server: Server = .{ .listener = try address.listen(io, .{ .reuse_address = true }) };
    defer server.listener.deinit(io);
    var serving = try io.concurrent(Server.serve, .{ &server, io });
    defer serving.cancel(io) catch {};

    const base_url = try allocator.print("http://127.0.0.1:{d}", .{server.listener.socket.address.getPort()});
    defer allocator.free(base_url);
    var transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent);
    defer transport.deinit();
    var worker: AudioWorker = .{
        .io = io,
        .allocator = allocator,
        .settings = .{ .base_url = base_url, .upload_token = "0123456789abcdef0123456789abcdef" },
        .transport = &transport,
    };
    try worker.audio().setServed("audio/bafy", false, 7);
    try serving.await(io);
    const received = server.received[0..server.length];
    try std.testing.expect(std.mem.startsWith(u8, received, "PUT /v1/served/audio/bafy HTTP/1.1\r\n"));
    try std.testing.expect(std.mem.endsWith(u8, received, "{\"served\":false,\"turn\":7}"));
}
