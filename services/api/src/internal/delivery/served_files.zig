//! Which stored files plyr.fm serves.
//!
//! Public tracks play from files plyr.fm holds under the audio's own CID, or
//! under the upload it came from, or the name the first plyr.fm gave it. Once no public track uses a file (deleted,
//! shared with fewer people, or its account gone) the audio worker is told to
//! stop serving it, and to start again when a public track names it. The bytes
//! stay, so both directions are one small write. Audio that a track played before
//! it was replaced closes too, a day after, and stays as one of its versions
//! (postgres_track_versions.zig); this thread also asks the worker how big each is.
//!
//! The worker hears a yes for every file something public names
//! (`plyr_catalog.open_files`), so it can refuse the ones it never heard about:
//! `FILES_NEED_A_YES` in services/audio. Covers, artists' pictures, page
//! backdrops and the atlas's sheet count as well as tracks.
//!
//! 30 days after every track that named a closed file is gone for good, the
//! worker deletes it. That is off unless `CLOSED_FILES_GO_FROM` holds a date, and
//! then only for files closed since: the apps before it didn't check that an
//! artist's own copy could be opened when they made a track private. A track that
//! is public again later plays a fresh copy from the artist's own server.
//!
//! Replaced audio past the room an artist has for it goes too, on its own clock
//! and whatever that date says: off their list first, its files a day later.
//!
//! A file can be behind several tracks, by different artists, so what counts is
//! every track that ever named it in public (`plyr_catalog.track_files`, kept by
//! a trigger on the track projection). Each must be known not to be public: a
//! record this index doesn't have is not proof of anything, and leaves the file up.
//! Anyone can name a file, so an account's records count only for its own
//! (migration 0096). When plyr.fm can't tell, this asks the account's server for
//! the file: whoever has it there is publishing their own copy.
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
const versions_module = @import("postgres_track_versions.zig");
const PostgresTrackVersions = versions_module.PostgresTrackVersions;
const Wake = @import("wake.zig").Wake;

const log = std.log.scoped(.served_files);

const user_agent = "plyr.fm-zig-served-files/0.1 (+https://plyr.fm)";
const batch_size: u32 = 20;
/// ingest wakes this for each change; the sweep finds accounts that came
/// or went, retries, and anything a missed wake left behind
const sweep_ms: i64 = 30_000;

var woken: Wake = .{};

/// Called by ingest after it projects a change to something that names files.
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
    var identity = zat.DidResolver.init(io, allocator);
    defer identity.deinit();
    identity.transport.user_agent = user_agent;
    var pds_transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent);
    defer pds_transport.deinit();
    const servers: Servers = .{ .io = io, .allocator = allocator, .identity = &identity, .transport = &pds_transport };
    const store: store_module.PostgresServedFilesStore = .{ .pool = pool };
    while (true) {
        const changed = batch(io, allocator, store, worker.audio()) catch |err| blk: {
            log.err("served files batch failed: {}", .{err});
            break :blk 0;
        };
        if (changed != 0) continue;
        const proven = askOwners(allocator, store, servers) catch |err| blk: {
            log.err("asking whose files they are failed: {}", .{err});
            break :blk 0;
        };
        if (proven != 0) continue;
        measure(allocator, .{ .pool = pool }, &worker) catch |err| log.err("measuring versions failed: {}", .{err});
        makeRoom(.{ .pool = pool }) catch |err| log.err("dropping versions failed: {}", .{err});
        const from = if (std.c.getenv("CLOSED_FILES_GO_FROM")) |date| std.mem.span(date) else null;
        deleteExpired(io, allocator, store, worker.audio(), from) catch |err| log.err("deleting closed files failed: {}", .{err});
        try woken.idle(io, sweep_ms);
    }
}

/// Returns how many files changed.
fn batch(io: std.Io, allocator: std.mem.Allocator, store: store_module.PostgresServedFilesStore, audio: store_module.Audio) !usize {
    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    var changed: usize = 0;
    for (try store.due(arena.allocator(), try nowMicros(io), batch_size)) |file| {
        switch (try store.settle(file, try nowMicros(io), audio)) {
            .opened => log.info("serving {s}", .{file}),
            .closed => log.info("stopped serving {s}", .{file}),
            .failed, .unchanged => continue,
        }
        changed += 1;
    }
    return changed;
}

/// Asks about a few files, so one that goes private never waits long behind
/// them. Returns how many turned out to be the account's.
fn askOwners(allocator: std.mem.Allocator, store: store_module.PostgresServedFilesStore, servers: Servers) !usize {
    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    var proven: usize = 0;
    for (try store.unproven(arena.allocator(), 2)) |claim| {
        const has_it = if (servers.have(claim)) true else |err| blk: {
            log.info("{s} names {s}, not found on its server: {s}", .{ claim.owner_did, claim.file, @errorName(err) });
            break :blk false;
        };
        try store.answered(claim, has_it);
        proven += @intFromBool(has_it);
    }
    return proven;
}

/// The accounts' own servers.
const Servers = struct {
    io: std.Io,
    allocator: std.mem.Allocator,
    identity: *zat.DidResolver,
    transport: *zat.HttpTransport,

    /// An error when the account's server doesn't hand out these very bytes.
    fn have(self: Servers, claim: store_module.Claim) !void {
        // 'audio/{cid}' or 'images/{cid}'
        const slash = std.mem.findScalar(u8, claim.file, '/') orelse return error.InvalidBlobCid;
        const cid = claim.file[slash + 1 ..];
        const bytes = try blob_mirror.fetchOwnBlob(self.io, self.allocator, self.identity, self.transport, claim.owner_did, cid);
        defer self.transport.allocator.free(bytes);
        try blob_mirror.verifyBlob(self.allocator, cid, bytes);
    }
};

fn deleteExpired(io: std.Io, allocator: std.mem.Allocator, store: store_module.PostgresServedFilesStore, audio: store_module.Audio, from: ?[]const u8) !void {
    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    for (try store.expired(arena.allocator(), from, try nowMicros(io), batch_size)) |file| {
        if (try store.delete(file, from, try nowMicros(io), audio)) log.info("deleted {s}", .{file});
    }
}

fn makeRoom(versions: PostgresTrackVersions) !void {
    const dropped = try versions.drop(versions_module.room_bytes);
    if (dropped != 0) log.info("{d} versions past their artists' room", .{dropped});
}

/// Asks how big the audio of new versions is, as the artist sent it.
fn measure(allocator: std.mem.Allocator, versions: PostgresTrackVersions, worker: *AudioWorker) !void {
    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    for (try versions.unasked(arena.allocator(), batch_size)) |file| {
        // no answer isn't one: it is asked again on the next sweep
        const held = worker.held(arena.allocator(), file) catch continue;
        try versions.learned(file, held);
    }
}

const AudioWorker = struct {
    io: std.Io,
    allocator: std.mem.Allocator,
    settings: blob_mirror.Settings,
    transport: *zat.HttpTransport,

    fn audio(self: *AudioWorker) store_module.Audio {
        return .{ .context = self, .set_served_fn = setServed, .delete_fn = delete };
    }

    /// Asked twice: the first ask after sitting idle can land on a connection
    /// the worker already closed. The turn makes a repeat harmless.
    fn setServed(context: *anyopaque, file: []const u8, served: bool, turn: i64) anyerror!void {
        const self: *AudioWorker = @ptrCast(@alignCast(context));
        var buffer: [64]u8 = undefined;
        try self.askTwice(file, .PUT, try std.mem.print(&buffer, "{{\"served\":{},\"turn\":{d}}}", .{ served, turn }), turn);
    }

    fn delete(context: *anyopaque, file: []const u8, turn: i64) anyerror!void {
        const self: *AudioWorker = @ptrCast(@alignCast(context));
        try self.askTwice(file, .DELETE, null, turn);
    }

    /// What the worker holds of a file, or null when it has none by that name.
    fn held(self: *AudioWorker, arena: std.mem.Allocator, file: []const u8) !?versions_module.Held {
        try pinned_tls.prepare(self.io, self.transport);
        var result = self.transport.fetch(.{
            .url = try arena.print("{s}/v1/served/{s}", .{ self.settings.base_url, file }),
            .method = .GET,
            .authorization = try arena.print("Bearer {s}", .{self.settings.upload_token}),
            .max_response_size = 4096,
            .on_redirect = .refuse,
            .deadline_ns = 15 * std.time.ns_per_s,
        }) catch |err| {
            log.warn("measuring {s}: {s}", .{ file, @errorName(err) });
            return error.WorkerUnavailable;
        };
        defer result.deinit(self.transport.allocator);
        if (result.status == .not_found) return null;
        if (result.status != .ok) {
            log.warn("measuring {s}: {d}", .{ file, @backingInt(result.status) });
            return error.WorkerRefused;
        }
        const Answer = struct { sizeBytes: i64, contentType: ?[]const u8 = null, storedAt: i64 };
        const answer = try std.json.parseFromSliceLeaky(Answer, arena, result.body, .{ .ignore_unknown_fields = true, .allocate = .alloc_always });
        return .{ .size_bytes = answer.sizeBytes, .media_type = answer.contentType, .stored_at_ms = answer.storedAt };
    }

    fn askTwice(self: *AudioWorker, file: []const u8, method: std.http.Method, body: ?[]const u8, turn: i64) !void {
        self.ask(file, method, body, turn) catch |err| switch (err) {
            error.WorkerUnavailable => try self.ask(file, method, body, turn),
            else => return err,
        };
    }

    fn ask(self: *AudioWorker, file: []const u8, method: std.http.Method, body: ?[]const u8, turn: i64) !void {
        try pinned_tls.prepare(self.io, self.transport);
        // a delete has no body, so its turn is in the address
        const url = if (body == null)
            try self.allocator.print("{s}/v1/served/{s}?turn={d}", .{ self.settings.base_url, file, turn })
        else
            try self.allocator.print("{s}/v1/served/{s}", .{ self.settings.base_url, file });
        defer self.allocator.free(url);
        const auth = try self.allocator.print("Bearer {s}", .{self.settings.upload_token});
        defer self.allocator.free(auth);
        var result = self.transport.fetch(.{
            .url = url,
            .method = method,
            .payload = body,
            .content_type = if (body == null) null else "application/json",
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
    _ = versions_module;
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
        until: []const u8 = "}",

        fn serve(self: *@This(), server_io: std.Io) !void {
            const stream = try self.listener.accept(server_io);
            defer stream.close(server_io);
            var read_buffer: [1024]u8 = undefined;
            var reader = stream.reader(server_io, &read_buffer);
            while (std.mem.find(u8, self.received[0..self.length], self.until) == null) {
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

    server.length = 0;
    server.until = "\r\n\r\n";
    var deleting = try io.concurrent(Server.serve, .{ &server, io });
    defer deleting.cancel(io) catch {};
    try worker.audio().delete("audio/bafy", 8);
    try deleting.await(io);
    try std.testing.expect(std.mem.startsWith(u8, server.received[0..server.length], "DELETE /v1/served/audio/bafy?turn=8 HTTP/1.1\r\n"));
}
