const std = @import("std");
const websocket = @import("websocket");
const zat = @import("zat");
const auth = @import("../jams/auth.zig");
const service_auth = @import("../atproto/service_auth.zig");
const model = @import("../jams/model.zig");
const protocol = @import("../jams/protocol.zig");
const room_store = @import("../jams/store.zig");
const queue_record = @import("../jams/queue_record.zig");
const account_preferences = @import("preferences.zig");
const account_terms = @import("../account/terms.zig");
const upload_admission = @import("../uploads/admission.zig");
const download_authorization = @import("../downloads/authorization.zig");
const PostgresRestrictions = @import("../space/postgres_restrictions.zig").PostgresRestrictions;
const track_versions = @import("../uploads/versions.zig");
const upload_inspection = @import("../uploads/inspection.zig");
const tickets = @import("../jams/tickets.zig");
const jam_people = @import("../jams/people.zig");
const radio_listeners = @import("../radio/listeners.zig");
const radio_station = @import("../radio/station.zig");
const config = @import("../../config.zig");
const telemetry = @import("../telemetry.zig");
const logfire = @import("logfire");

const allocator = std.heap.smp_allocator;
const max_outbox_bytes = 512 * 1024;
/// Clients ping every 10 seconds; a peer silent for longer than this is gone
/// without a close frame (network loss, a killed tab) and must release output.
const idle_timeout_ms = 30_000;
/// joins, settings and terms answered at once; opening the app asks for two or
/// three together. half the pool's threads stay free for the sockets.
const max_admissions = 8;
const pool_threads = 2 * max_admissions;
/// listener counts answered at once: they wait their turn rather than a queue's
const max_radio_admissions = 3;
threadlocal var response_status: u16 = 0;

pub fn run(a: std.mem.Allocator, io: std.Io, settings: config.Config) !void {
    if (env("FLY_APP_NAME") != null and std.mem.eql(u8, env("JAM_TEST_MODE") orelse "", "1")) return error.TestModeForbidden;
    const url = settings.redis_url orelse return error.RedisRequired;
    if (env("FLY_APP_NAME") != null and settings.database_url == null) return error.QueueDatabaseRequired;
    const plc_url = env("PLC_DIRECTORY_URL") orelse "https://plc.directory";
    var signing_keys: service_auth.SigningKeys = .init(allocator, io, plc_url);
    defer signing_keys.deinit();
    var context: Context = .{
        .io = io,
        .store = try room_store.Store.init(a, io, url, settings.track_collection),
        .tickets = try tickets.Tickets.init(a, io, url),
        .radio = try radio_listeners.Listeners.init(a, io, url),
        .people = try jam_people.People.init(a, io, url),
        .auth_config = .{
            .audience = env("JAM_SERVICE_AUDIENCE") orelse "did:web:api.plyr.fm#plyr_jams",
            .previous_audience = env("JAM_PREVIOUS_SERVICE_AUDIENCE") orelse "did:web:jams.next.plyr.fm#jams",
            .method = env("JAM_JOIN_METHOD") orelse "fm.plyr.next.jam.join",
            .space_type = env("JAM_SPACE_TYPE") orelse "fm.plyr.next.jam",
            .plc_url = plc_url,
            .keys = &signing_keys,
            .test_pds_origin = if (std.mem.eql(u8, env("JAM_TEST_MODE") orelse "", "1")) env("JAM_TEST_PDS_ORIGIN") else null,
        },
        .origins = settings.cors_allowed_origins,
        .records = if (settings.database_url) |database| try queue_record.Records.init(a, io, database, @min(settings.database_pool_size, 4)) else null,
    };
    var download_auth = context.auth_config;
    if (!std.mem.endsWith(u8, settings.track_collection, ".track")) return error.InvalidDownloadSettings;
    download_auth.method = try a.print("{s}.download.authorize", .{settings.track_collection[0 .. settings.track_collection.len - ".track".len]});
    const budget_ms = if (env("DOWNLOAD_AUTH_BUDGET_MS")) |text| try std.fmt.parseInt(u64, text, 10) else 15_000;
    if (budget_ms == 0 or budget_ms > 15_000) return error.InvalidDownloadSettings;
    // settings writes may also name their own method, so a consent screen says "update settings", not "join jams"
    context.settings_auth = context.auth_config;
    context.settings_auth.method = try a.print("{s}.settings.update", .{settings.track_collection[0 .. settings.track_collection.len - ".track".len]});
    context.download_settings = .{ .identity = download_auth.identity(), .track_collection = settings.track_collection, .audio_space_type = env("SPACE_TYPE_NSID"), .budget_ns = budget_ms * std.time.ns_per_ms };
    // takedowns gate downloads like checkAccess
    if (context.records) |records| {
        context.space_restrictions = .{ .pool = records.pool };
        context.download_settings.?.restrictions = context.space_restrictions.?.restrictions();
    }
    context.upload_settings = try upload_admission.fromEnvironment(a, settings.track_collection, context.auth_config.identity());
    if (context.records) |records| if (context.upload_settings) |*upload_settings| {
        upload_settings.terms = .{ .pool = records.pool };
    };
    defer context.store.deinit();
    defer context.tickets.deinit();
    defer context.people.deinit();
    defer if (context.records) |*records| records.deinit();
    const bounded = try context.store.expireUnbounded();
    if (bounded > 0) std.log.info("gave {d} unbounded room states an expiry", .{bounded});
    const recorder = try std.Thread.spawn(.{}, Context.record, .{&context});
    defer {
        context.stopping.store(true, .release);
        recorder.join();
    }
    const cursor = try context.tickets.latestEvent(a);
    defer a.free(cursor);
    const greeter = try std.Thread.spawn(.{}, Context.greet, .{&context});
    defer {
        context.stopping.store(true, .release);
        greeter.join();
    }
    const fanout = try std.Thread.spawn(.{}, Context.tail, .{ &context, cursor });
    defer {
        context.stopping.store(true, .release);
        fanout.join();
    }
    var server = try websocket.Server(Handler).init(a, io, .{
        .address = "0.0.0.0",
        .port = settings.port,
        .max_conn = settings.max_connections,
        .max_message_size = 64 * 1024,
        .handshake = .{ .timeout = 5, .max_size = 65535, .max_headers = 40 },
        .thread_pool = .{ .count = pool_threads, .backlog = 128 },
        .worker_count = 1,
    });
    defer server.deinit();
    std.log.info("Jam coordinator listening on {d}", .{settings.port});
    try server.listen(&context);
}

const Context = struct {
    io: std.Io,
    store: room_store.Store,
    tickets: tickets.Tickets,
    radio: radio_listeners.Listeners,
    people: jam_people.People,
    auth_config: auth.Config,
    settings_auth: auth.Config = undefined,
    upload_settings: ?upload_admission.Settings = null,
    download_settings: ?download_authorization.Settings = null,
    space_restrictions: ?PostgresRestrictions = null,
    download_admissions: std.atomic.Value(u8) = .init(0),
    origins: []const u8,
    records: ?queue_record.Records,
    admissions: std.atomic.Value(u8) = .init(0),
    upload_admissions: std.atomic.Value(u8) = .init(0),
    radio_admissions: std.atomic.Value(u8) = .init(0),
    peers: std.ArrayList(*Peer) = .empty,
    /// held from looking who is connected until redis has heard it, so nobody who leaves in between is put back
    vouching: std.Io.Mutex = .init,
    mutex: std.Io.Mutex = .init,
    stopping: std.atomic.Value(bool) = .init(false),

    fn allowed(self: *Context, origin: []const u8) bool {
        if (origin.len == 0) return true;
        var values = std.mem.splitScalar(u8, self.origins, ',');
        while (values.next()) |value| if (std.mem.eql(u8, std.mem.trim(u8, value, " "), origin)) return true;
        return false;
    }
    fn broadcast(self: *Context, room: []const u8, body: []const u8) void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        for (self.peers.items) |peer| if (std.mem.eql(u8, peer.ticket.admission.room, room)) peer.enqueue(body);
    }
    /// Whether anyone on this machine is in the room.
    fn present(self: *Context, room: []const u8) bool {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        for (self.peers.items) |peer| if (std.mem.eql(u8, peer.ticket.admission.room, room)) return true;
        return false;
    }
    /// This machine's clock, for its own deadlines. Anything a client compares with a room's state uses the store's.
    fn nowMs(self: *Context) i64 {
        return std.Io.Timestamp.now(self.io, .real).toMilliseconds();
    }
    /// Copies changed queues and Jam rooms to PostgreSQL. Any machine may take any room; one takes each.
    /// What is still unsaved when this machine stops stays in Redis for the others, or the next one.
    fn record(self: *Context) void {
        while (!self.stopping.load(.acquire)) {
            std.Io.sleep(self.io, .fromMilliseconds(1000), .awake) catch {};
            self.recordChanged();
        }
    }
    fn recordChanged(self: *Context) void {
        const records = if (self.records) |*value| value else return;
        while (!self.stopping.load(.acquire)) {
            var taken = self.store.takeUnsaved(allocator) catch |err| return std.log.warn("changed queues not read: {s}", .{@errorName(err)});
            defer taken.deinit();
            if (taken.rooms.len == 0) return;
            self.saveTaken(records, &taken) catch |err| return std.log.warn("queue record write failed: {s}", .{@errorName(err)});
        }
    }
    fn saveTaken(self: *Context, records: *queue_record.Records, taken: *room_store.Unsaved) !void {
        const a = taken.arena.allocator();
        var queues: std.ArrayList(queue_record.Records.Entry) = .empty;
        var rooms: std.ArrayList(queue_record.Records.Entry) = .empty;
        const names = try a.alloc([]const u8, taken.rooms.len);
        for (taken.rooms, names) |room, *name| {
            name.* = room.name;
            const state = room.state orelse continue;
            const owner = auth.queueOwner(room.name);
            if ((owner != null) != (state.personal != null)) continue;
            try (if (owner == null) &rooms else &queues).append(a, .{ .name = owner orelse room.name, .state = state });
        }
        try saveAll(records, .queues, queues.items, taken.serverTimeMs);
        try saveAll(records, .rooms, rooms.items, taken.serverTimeMs);
        try self.store.saved(allocator, taken.lease, names);
    }
    /// Tells every jam on this machine who is in it: a newcomer at once, everyone else when that changes.
    fn greet(self: *Context) void {
        var told: std.StringHashMapUnmanaged(jam_people.Room) = .empty;
        var last = std.heap.ArenaAllocator.init(allocator);
        defer last.deinit();
        while (!self.stopping.load(.acquire)) {
            for (0..4) |_| {
                std.Io.sleep(self.io, .fromMilliseconds(jam_people.vouch_every_ms / 4), .awake) catch {};
                if (self.newcomer()) break;
            }
            var arena = std.heap.ArenaAllocator.init(allocator);
            const next = self.tellPeople(arena.allocator(), &told) catch |err| {
                std.log.warn("who is in a jam not told: {s}", .{@errorName(err)});
                arena.deinit();
                continue;
            };
            last.deinit();
            last = arena;
            told = next;
        }
    }
    fn newcomer(self: *Context) bool {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        for (self.peers.items) |peer| if (!peer.greeted) return true;
        return false;
    }
    fn leave(self: *Context, a: std.mem.Allocator, room: []const u8, did: []const u8) !void {
        self.vouching.lockUncancelable(self.io);
        defer self.vouching.unlock(self.io);
        try self.people.leave(a, room, did);
    }
    fn tellPeople(self: *Context, a: std.mem.Allocator, told: *const std.StringHashMapUnmanaged(jam_people.Room)) !std.StringHashMapUnmanaged(jam_people.Room) {
        self.vouching.lockUncancelable(self.io);
        defer self.vouching.unlock(self.io);
        var here: std.StringHashMapUnmanaged(std.ArrayList([]const u8)) = .empty;
        {
            self.mutex.lockUncancelable(self.io);
            defer self.mutex.unlock(self.io);
            for (self.peers.items) |peer| {
                if (peer.ticket.client != null or peer.left.load(.monotonic)) continue;
                const room = try here.getOrPut(a, peer.ticket.admission.room);
                if (!room.found_existing) {
                    room.key_ptr.* = try a.dupe(u8, peer.ticket.admission.room);
                    room.value_ptr.* = .empty;
                }
                try room.value_ptr.append(a, try a.dupe(u8, peer.ticket.admission.actor));
            }
        }
        var next: std.StringHashMapUnmanaged(jam_people.Room) = .empty;
        var rooms = here.iterator();
        while (rooms.next()) |entry| {
            const room = entry.key_ptr.*;
            const now = try self.people.vouch(a, room, entry.value_ptr.items);
            try next.put(a, room, now);
            const same = if (told.get(room)) |before| before.eql(now) else false;
            if (now.ended) {
                try self.end(a, room, entry.value_ptr.items, now.moved, if (told.get(room)) |before| before.ended else false);
                continue;
            }
            const body = try std.json.Stringify.valueAlloc(a, .{ .type = "people", .people = now.people, .count = now.count, .away = now.away, .look = now.look }, .{});
            self.mutex.lockUncancelable(self.io);
            defer self.mutex.unlock(self.io);
            for (self.peers.items) |peer| if (std.mem.eql(u8, peer.ticket.admission.room, room) and !(same and peer.greeted)) {
                peer.greeted = true;
                peer.enqueue(body);
            };
        }
        try self.tellAccounts(a, &next);
        return next;
    }
    /// A jam that's over stops, and everyone in it here hears so and where its host is now. They get a moment to go, and
    /// then their connections close; coming back is refused.
    fn end(self: *Context, a: std.mem.Allocator, room: []const u8, here: []const []const u8, moved: ?[]const u8, told: bool) !void {
        for (here) |did| try self.people.leave(a, room, did);
        if (!told) if (try self.store.read(a, room)) |value| {
            var snapshot = value;
            defer snapshot.deinit();
            const state = snapshot.state;
            const host = (auth.jamOf(room) orelse return).host;
            // apps that don't know a jam can end at least go quiet
            if (state.playing) if (self.store.applyAsClient(a, room, host, host, .{ .id = "ended", .epoch = state.epoch, .expectedRevision = state.revision, .occurrence = state.occurrence, .action = .pause }, .{})) |value_applied| {
                var applied = value_applied;
                applied.deinit();
            } else |err| std.log.warn("jam that ended not stopped: {s}", .{@errorName(err)});
        };
        const body = try std.json.Stringify.valueAlloc(a, .{ .type = "ended", .moved = moved }, .{});
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        for (self.peers.items) |peer| if (std.mem.eql(u8, peer.ticket.admission.room, room)) {
            if (told and peer.greeted) {
                peer.goodbye = "ended";
                peer.stop();
                continue;
            }
            peer.greeted = true;
            peer.enqueue(body);
        };
    }
    /// Tells an account's open clients which jam it's in, and who is there, whether or not that client is in it too.
    fn tellAccounts(self: *Context, a: std.mem.Allocator, next: *std.StringHashMapUnmanaged(jam_people.Room)) !void {
        var accounts: std.array_hash_map.String(void) = .empty;
        {
            self.mutex.lockUncancelable(self.io);
            defer self.mutex.unlock(self.io);
            for (self.peers.items) |peer| if (peer.ticket.client != null and !accounts.contains(peer.ticket.admission.actor))
                try accounts.put(a, try a.dupe(u8, peer.ticket.admission.actor), {});
        }
        for (accounts.keys(), try self.people.rooms(a, accounts.keys())) |did, in| {
            var body: []const u8 = "{\"type\":\"jam\",\"jam\":null}";
            if (in) |room| if (auth.jamOf(room)) |jam| {
                const people = next.get(room) orelse blk: {
                    const found = try self.people.vouch(a, room, &.{});
                    try next.put(a, room, found);
                    break :blk found;
                };
                if (!people.ended) body = try std.json.Stringify.valueAlloc(a, .{ .type = "jam", .jam = .{ .host = jam.host, .key = jam.key, .people = people.people, .count = people.count, .away = people.away } }, .{});
            };
            const said = std.hash.Wyhash.hash(0, body);
            self.mutex.lockUncancelable(self.io);
            defer self.mutex.unlock(self.io);
            for (self.peers.items) |peer| if (peer.ticket.client != null and std.mem.eql(u8, peer.ticket.admission.actor, did) and !(peer.greeted and peer.jam_said == said)) {
                peer.greeted = true;
                peer.jam_said = said;
                peer.enqueue(body);
            };
        }
    }
    fn expire(self: *Context) void {
        const now = self.nowMs();
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        for (self.peers.items) |peer| {
            const quiet = idle(now, peer.last_message_ms.load(.monotonic));
            if (now >= peer.ticket.admission.expires_ms or quiet) {
                if (quiet) peer.idle.store(true, .monotonic);
                if (peer.goodbye.len == 0) peer.goodbye = if (quiet) "quiet" else "pass ran out";
                peer.stop();
            }
        }
    }
    fn tail(self: *Context, start: []const u8) void {
        var cursor = allocator.dupe(u8, start) catch return;
        defer allocator.free(cursor);
        while (!self.stopping.load(.acquire)) {
            var events = self.store.readGlobalEvents(allocator, cursor) catch |err| {
                std.log.warn("Jam event reader reconnecting: {s}", .{@errorName(err)});
                self.resync();
                std.Io.sleep(self.io, .fromMilliseconds(100), .awake) catch {};
                continue;
            };
            defer events.deinit();
            if (events.needsResync) self.resync();
            for (events.events, 1..) |event, following| {
                // one read covers every change to a room in this batch, and every machine sees every room's changes
                const again = for (events.events[following..]) |later| {
                    if (std.mem.eql(u8, later.room, event.room)) break true;
                } else false;
                if (again or !self.present(event.room)) continue;
                var snapshot = (self.store.follow(allocator, event.room) catch continue) orelse continue;
                defer snapshot.deinit();
                const body = std.json.Stringify.valueAlloc(allocator, .{ .type = "state", .state = snapshot.state, .serverTimeMs = snapshot.serverTimeMs }, .{}) catch continue;
                defer allocator.free(body);
                self.broadcast(event.room, body);
            }
            if (!std.mem.eql(u8, cursor, events.lastEventId)) {
                const next = allocator.dupe(u8, events.lastEventId) catch continue;
                allocator.free(cursor);
                cursor = next;
            }
            self.expire();
        }
    }
    fn resync(self: *Context) void {
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const a = arena.allocator();
        var rooms: std.StringHashMapUnmanaged(void) = .empty;
        self.mutex.lockUncancelable(self.io);
        for (self.peers.items) |peer| {
            const room = peer.ticket.admission.room;
            if (!rooms.contains(room)) rooms.put(a, a.dupe(u8, room) catch continue, {}) catch {};
        }
        self.mutex.unlock(self.io);
        var keys = rooms.keyIterator();
        while (keys.next()) |key| {
            const room = key.*;
            var snapshot = (self.store.read(a, room) catch continue) orelse continue;
            defer snapshot.deinit();
            const body = std.json.Stringify.valueAlloc(a, .{ .type = "state", .state = snapshot.state, .serverTimeMs = snapshot.serverTimeMs }, .{}) catch continue;
            self.broadcast(room, body);
        }
    }
};

const Peer = struct {
    context: *Context,
    conn: *websocket.Conn,
    arena: std.heap.ArenaAllocator,
    ticket: tickets.Ticket,
    writer: ?std.Thread = null,
    mutex: std.Io.Mutex = .init,
    changed: std.Io.Condition = .init,
    outbox: [16]?[]u8 = @splat(null),
    count: usize = 0,
    bytes: usize = 0,
    stopped: bool = false,
    window_ms: i64 = 0,
    messages: usize = 0,
    last_message_ms: std.atomic.Value(i64),
    /// has been told who is in the jam, or which jam the account is in; under the context's lock
    greeted: bool = false,
    /// on an account's own socket: what it was last told about the jam the account is in; under the context's lock
    jam_said: u64 = 0,
    /// left the jam on purpose, so this connection no longer says they're in it
    left: std.atomic.Value(bool) = .init(false),
    /// stopped for going quiet, not for closing
    idle: std.atomic.Value(bool) = .init(false),
    /// said on the way out, so they know at once and come straight back; without it a proxy sits on the news for seconds
    goodbye: []const u8 = "",

    fn enqueue(self: *Peer, body: []const u8) void {
        const io = self.context.io;
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        if (self.stopped) return;
        if (self.count == self.outbox.len or self.bytes + body.len > max_outbox_bytes) {
            self.stopped = true;
            self.changed.signal(io);
            self.conn.interruptRead();
            return;
        }
        self.outbox[self.count] = allocator.dupe(u8, body) catch {
            self.stopped = true;
            self.changed.signal(io);
            self.conn.interruptRead();
            return;
        };
        self.count += 1;
        self.bytes += body.len;
        self.changed.signal(io);
    }
    fn stop(self: *Peer) void {
        self.mutex.lockUncancelable(self.context.io);
        self.stopped = true;
        self.changed.signal(self.context.io);
        self.mutex.unlock(self.context.io);
        self.conn.interruptRead();
    }
    fn send(self: *Peer) void {
        const io = self.context.io;
        while (true) {
            self.mutex.lockUncancelable(io);
            while (!self.stopped and self.count == 0) self.changed.waitUncancelable(io, &self.mutex);
            if (self.stopped) {
                self.mutex.unlock(io);
                if (self.goodbye.len > 0) self.conn.writeClose(.{ .reason = self.goodbye }) catch {};
                return;
            }
            const body = self.outbox[0].?;
            self.count -= 1;
            for (0..self.count) |index| self.outbox[index] = self.outbox[index + 1];
            self.outbox[self.count] = null;
            self.bytes -= body.len;
            self.mutex.unlock(io);
            defer allocator.free(body);
            self.conn.writeText(body) catch {
                self.stop();
                return;
            };
        }
    }
};

const Handler = struct {
    peer: *Peer,

    pub fn init(handshake: *const websocket.Handshake, conn: *websocket.Conn, context: *Context) !Handler {
        const origin = handshake.headers.get("origin") orelse "";
        if (!context.allowed(origin) or !std.mem.startsWith(u8, handshake.url, "/v1/jams/socket?")) return error.AccessDenied;
        var arena = std.heap.ArenaAllocator.init(allocator);
        errdefer arena.deinit();
        const a = arena.allocator();
        const token = query(handshake.url, "ticket") orelse return error.InvalidTicket;
        const ticket = try context.tickets.consume(a, token);
        const now = context.nowMs();
        if (!std.mem.eql(u8, ticket.origin, origin) or ticket.admission.expires_ms <= now) return error.AccessDenied;
        const peer = try allocator.create(Peer);
        errdefer allocator.destroy(peer);
        peer.* = .{ .context = context, .conn = conn, .arena = arena, .ticket = ticket, .last_message_ms = .init(now) };
        try conn.writeTimeout(500);
        context.mutex.lockUncancelable(context.io);
        defer context.mutex.unlock(context.io);
        if (context.peers.items.len >= 128) return error.Capacity;
        try context.peers.append(allocator, peer);
        return .{ .peer = peer };
    }
    pub fn afterInit(self: *Handler) !void {
        self.peer.writer = try std.Thread.spawn(.{}, Peer.send, .{self.peer});
        var snapshot = (try self.peer.context.store.read(allocator, self.peer.ticket.admission.room)) orelse return error.RoomNotStarted;
        defer snapshot.deinit();
        if ((snapshot.state.personal != null) != (self.peer.ticket.client != null)) return error.AccessDenied;
        if (self.peer.ticket.client) |client| {
            var connected = try self.lifecycle(.connected, snapshot.state, client);
            defer connected.deinit();
            const initial = try std.json.Stringify.valueAlloc(allocator, .{ .type = "state", .state = connected.snapshot.state, .serverTimeMs = connected.snapshot.serverTimeMs }, .{});
            defer allocator.free(initial);
            self.peer.enqueue(initial);
            return;
        }
        const body = try std.json.Stringify.valueAlloc(allocator, .{ .type = "state", .state = snapshot.state, .serverTimeMs = snapshot.serverTimeMs }, .{});
        defer allocator.free(body);
        self.peer.enqueue(body);
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const admission = self.peer.ticket.admission;
        self.peer.context.people.enter(arena.allocator(), admission.room, admission.actor) catch |err| std.log.warn("coming into a jam not kept: {s}", .{@errorName(err)});
    }
    pub fn clientMessage(self: *Handler, data: []const u8) !void {
        const peer = self.peer;
        const context = peer.context;
        const now = context.nowMs();
        peer.last_message_ms.store(now, .monotonic);
        if (now >= peer.ticket.admission.expires_ms) return error.AccessDenied;
        if (now - peer.window_ms >= 1000) {
            peer.window_ms = now;
            peer.messages = 0;
        }
        peer.messages += 1;
        if (peer.messages > 30) return error.RateLimited;
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const value = try std.json.parseFromSliceLeaky(std.json.Value, a, data, .{});
        if (std.mem.eql(u8, auth.string(value, "type") orelse "", "ping")) {
            var snapshot = (try context.store.read(a, peer.ticket.admission.room)) orelse return error.RoomNotStarted;
            defer snapshot.deinit();
            const current = try std.json.Stringify.valueAlloc(a, .{ .type = "state", .state = snapshot.state, .serverTimeMs = snapshot.serverTimeMs }, .{});
            peer.enqueue(current);
            const body = try std.json.Stringify.valueAlloc(a, .{ .type = "pong", .id = auth.string(value, "id") orelse "", .serverTimeMs = snapshot.serverTimeMs, .clientTimeMs = if (value == .object) value.object.get("clientTimeMs") else null }, .{});
            peer.enqueue(body);
            return;
        }
        if (peer.ticket.client == null and std.mem.eql(u8, auth.string(value, "type") orelse "", "look")) {
            const look = std.meta.stringToEnum(jam_people.Look, auth.string(value, "look") orelse "") orelse return;
            if (std.mem.eql(u8, peer.ticket.admission.actor, peer.ticket.admission.host)) try context.people.pick(a, peer.ticket.admission.room, look);
            return;
        }
        // someone who closed the app without leaving can do it from any other open device of theirs
        if (peer.ticket.client != null and std.mem.eql(u8, auth.string(value, "type") orelse "", "leave")) {
            const actor = peer.ticket.admission.actor;
            return context.leave(a, (try context.people.rooms(a, &.{actor}))[0] orelse return, actor);
        }
        const command = try std.json.parseFromValueLeaky(model.Command, a, value, .{ .ignore_unknown_fields = true });
        var applied = try context.store.applyAsClient(a, peer.ticket.admission.room, peer.ticket.admission.actor, peer.ticket.admission.host, command, peer.ticket.client orelse .{});
        defer applied.deinit();
        if (command.action == .transfer and applied.outcome == .applied) outputEvent("moved", false);
        const body = try std.json.Stringify.valueAlloc(a, .{ .type = "result", .id = command.id, .outcome = applied.outcome, .state = applied.snapshot.state, .serverTimeMs = applied.snapshot.serverTimeMs }, .{});
        peer.enqueue(body);
    }
    fn lifecycle(self: *Handler, action: model.Action, state: model.State, original: protocol.Client) !room_store.Applied {
        var client = original;
        client.internal = true;
        const id = try allocator.print("{s}-{s}", .{ @tagName(action), client.connection });
        defer allocator.free(id);
        return self.peer.context.store.applyAsClient(allocator, self.peer.ticket.admission.room, self.peer.ticket.admission.actor, self.peer.ticket.admission.host, .{ .id = id, .epoch = state.epoch, .expectedRevision = state.revision, .occurrence = state.occurrence, .action = action }, client);
    }
    /// Someone leaving a jam closes its connection properly. A phone going to sleep, a page going away (1001) or a
    /// client about to come back (4000) isn't leaving.
    pub fn clientClose(self: *Handler, data: []const u8) !void {
        const peer = self.peer;
        const code = if (data.len < 2) 1000 else std.mem.readInt(u16, data[0..2], .big);
        if (peer.ticket.client == null and code == 1000) {
            peer.left.store(true, .monotonic);
            var arena = std.heap.ArenaAllocator.init(allocator);
            defer arena.deinit();
            const admission = peer.ticket.admission;
            peer.context.leave(arena.allocator(), admission.room, admission.actor) catch |err| std.log.warn("leaving a jam not kept: {s}", .{@errorName(err)});
        }
        try peer.conn.writeClose(.{});
    }
    pub fn close(self: *Handler) void {
        const peer = self.peer;
        const context = peer.context;
        context.mutex.lockUncancelable(context.io);
        for (context.peers.items, 0..) |candidate, index| if (candidate == peer) {
            _ = context.peers.swapRemove(index);
            break;
        };
        context.mutex.unlock(context.io);
        if (peer.ticket.client) |client| {
            if (context.store.read(allocator, peer.ticket.admission.room) catch null) |value| {
                var snapshot = value;
                defer snapshot.deinit();
                const was_playing = snapshot.state.playing;
                if (self.lifecycle(.disconnected, snapshot.state, client)) |value_applied| {
                    var applied = value_applied;
                    defer applied.deinit();
                    if (was_playing and !applied.snapshot.state.playing and if (applied.snapshot.state.personal) |personal| personal.disconnected else false)
                        outputEvent("disconnected", peer.idle.load(.monotonic));
                } else |_| {}
            }
        }
        peer.stop();
        if (peer.writer) |writer| writer.join();
        for (peer.outbox) |body| if (body) |bytes| allocator.free(bytes);
        peer.arena.deinit();
        allocator.destroy(peer);
    }
    pub fn httpFallback(conn: *websocket.Conn, method: []const u8, url: []const u8, body: []const u8, headers: *websocket.Handshake.KeyValue, context: *Context) void {
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const a = arena.allocator();
        response_status = 0;
        const traced = telemetry.Request.begin(a, method, url, null);
        defer traced.end(response_status);
        traced.app(a, headers.get("user-agent"), headers.get("origin"));
        const origin = headers.get("origin") orelse "";
        if (!context.allowed(origin)) return http(conn, a, 403, "{}", "");
        if (std.mem.eql(u8, method, "OPTIONS")) return http(conn, a, 204, "", origin);
        if (std.mem.eql(u8, url, "/health") or std.mem.eql(u8, url, "/ready")) {
            _ = context.store.nowMs() catch return http(conn, a, 503, "{}", origin);
            return http(conn, a, 200, "{\"status\":\"ok\",\"role\":\"jams\"}", origin);
        }
        if (std.mem.eql(u8, url, "/.well-known/did.json")) {
            const doc = context.auth_config.didDocument(a, headers.get("host") orelse "", env("JAM_PUBLIC_URL") orelse "https://jams.next.plyr.fm") catch return;
            return http(conn, a, if (doc == null) 404 else 200, doc orelse "{}", origin);
        }
        if (std.mem.eql(u8, url, "/v1/downloads/authorize")) {
            if (!std.mem.eql(u8, method, "POST") or body.len > 8192) return http(conn, a, 400, "{}", origin);
            if (context.download_admissions.fetchAdd(1, .acq_rel) >= 1) {
                _ = context.download_admissions.fetchSub(1, .acq_rel);
                return http(conn, a, 503, "{}", origin);
            }
            defer _ = context.download_admissions.fetchSub(1, .acq_rel);
            const settings = context.download_settings orelse return http(conn, a, 503, "{}", origin);
            const response = download_authorization.authorize(a, context.io, settings, body) catch |err| {
                traced.failed(err);
                return http(conn, a, switch (err) {
                    error.InvalidRequest => 400,
                    error.InvalidIdentity, error.DownloadDenied => 403,
                    error.TrackChanged => 409,
                    else => 503,
                }, "{}", origin);
            };
            return http(conn, a, 200, response, origin);
        }
        if (listenersStation(url)) |station| {
            if (context.radio_admissions.fetchAdd(1, .acq_rel) >= max_radio_admissions) {
                _ = context.radio_admissions.fetchSub(1, .acq_rel);
                return http(conn, a, 503, "{}", origin);
            }
            defer _ = context.radio_admissions.fetchSub(1, .acq_rel);
            return listeners(conn, a, method, body, origin, context, station) catch |err| {
                traced.failed(err);
                http(conn, a, switch (err) {
                    error.InvalidRequest => 400,
                    else => 503,
                }, "{}", origin);
            };
        }
        const upload_inspect = std.mem.eql(u8, url, "/internal/uploads/inspect");
        const legacy_gated = std.mem.eql(u8, url, "/v1/legacy-gated/authorize");
        const versions = std.mem.eql(u8, url, "/v1/tracks/versions");
        if (upload_inspect or legacy_gated or versions or std.mem.eql(u8, url, "/v1/uploads/authorize")) {
            if (!std.mem.eql(u8, method, "POST") or body.len > 8192) return http(conn, a, 400, "{}", origin);
            const upload_settings = context.upload_settings orelse return http(conn, a, 503, "{}", origin);
            if (upload_inspect and !upload_admission.authorizedInternal(headers.get("authorization") orelse "", upload_settings.secret)) return http(conn, a, 403, "{}", origin);
            if (context.upload_admissions.fetchAdd(1, .acq_rel) >= 2) {
                _ = context.upload_admissions.fetchSub(1, .acq_rel);
                return http(conn, a, 503, "{}", origin);
            }
            defer _ = context.upload_admissions.fetchSub(1, .acq_rel);
            return upload(conn, a, body, origin, context, upload_settings, if (upload_inspect) .inspect else if (legacy_gated) .legacy_gated else if (versions) .versions else .authorize) catch |err| {
                traced.failed(err);
                http(conn, a, switch (err) {
                    error.TermsRequired => return http(conn, a, 403, terms_required, origin),
                    error.InvalidUpload => 400,
                    error.InvalidIdentity, error.UploadPaused => 403,
                    else => 503,
                }, "{}", origin);
            };
        }
        const personal_join = std.mem.eql(u8, url, "/v1/playback/join");
        const door_request = std.mem.eql(u8, url, "/v1/jams/door");
        const hosting_request = std.mem.eql(u8, url, "/v1/jams/hosting");
        const settings = std.mem.eql(u8, url, "/v1/preferences");
        const terms_request = std.mem.eql(u8, url, "/v1/terms");
        const grants_request = std.mem.eql(u8, url, "/v1/sign-in-grants");
        if (!std.mem.eql(u8, method, "POST") or (!personal_join and !settings and !terms_request and !grants_request and !door_request and !hosting_request and !std.mem.eql(u8, url, "/v1/jams/join")) or body.len > (if (personal_join) @as(usize, 63 * 1024) else 60 * 1024)) return http(conn, a, 404, "{}", origin);
        if (context.admissions.fetchAdd(1, .acq_rel) >= max_admissions) {
            _ = context.admissions.fetchSub(1, .acq_rel);
            return http(conn, a, 503, "{}", origin);
        }
        defer _ = context.admissions.fetchSub(1, .acq_rel);
        if (terms_request) return termsStatus(conn, a, body, origin, context) catch |err| {
            traced.failed(err);
            std.log.warn("terms request failed: {s}", .{@errorName(err)});
            http(conn, a, switch (err) {
                error.StaleTerms => return http(conn, a, 409, std.json.Stringify.valueAlloc(a, .{ .@"error" = "StaleTerms", .current = account_terms.current_version }, .{}) catch return, origin),
                error.InvalidRequest => 400,
                error.InvalidIdentity => 403,
                else => 503,
            }, "{}", origin);
        };
        if (grants_request) return signInGrants(conn, a, body, origin, context) catch |err| {
            traced.failed(err);
            http(conn, a, switch (err) {
                error.InvalidRequest => 400,
                else => 503,
            }, "{}", origin);
        };
        if (settings) return preferences(conn, a, body, origin, context) catch |err| {
            traced.failed(err);
            std.log.warn("settings request failed: {s}", .{@errorName(err)});
            http(conn, a, switch (err) {
                error.InvalidRequest, error.InvalidPreferences => 400,
                error.InvalidIdentity => 403,
                else => 503,
            }, "{}", origin);
        };
        (if (door_request) door(conn, a, body, origin, context) else if (hosting_request) hosting(conn, a, body, origin, context) else join(conn, a, body, origin, context, personal_join)) catch |err| {
            traced.failed(err);
            std.log.warn("Jam admission failed: {s}", .{@errorName(err)});
            const result = std.json.Stringify.valueAlloc(a, .{ .@"error" = .{ .message = if (personal_join) "Could not open your queue" else switch (err) {
                error.RoomNotStarted => "The host needs to start this Jam",
                else => "Could not authorize this Jam",
            } } }, .{}) catch return;
            const status: u16 = switch (err) {
                error.RoomNotStarted => 409,
                error.InvalidClient, error.InvalidRequest => 400,
                error.InvalidRoom, error.InvalidIdentity, error.InvalidDelegation, error.InvalidCredential, error.AccessDenied => 403,
                else => 503,
            };
            http(conn, a, status, result, origin);
        };
    }
};

/// What a sign-in to this account should ask its host for, beyond the standard
/// permissions. Asked before anyone is signed in, so it carries no proof of who is
/// asking and answers only this: a teal.fm listener's plays are public already.
fn signInGrants(conn: *websocket.Conn, a: std.mem.Allocator, body: []const u8, origin: []const u8, context: *Context) !void {
    const Request = struct { did: []const u8 };
    const request = std.json.parseFromSliceLeaky(Request, a, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return error.InvalidRequest,
    };
    if (zat.Did.parse(request.did) == null) return error.InvalidRequest;
    const records = context.records orelse return error.PreferencesUnavailable;
    const store: account_preferences.Preferences = .{ .pool = records.pool };
    http(conn, a, 200, try std.json.Stringify.valueAlloc(a, .{ .teal = try store.scrobbles(request.did) }, .{}), origin);
}

fn preferences(conn: *websocket.Conn, a: std.mem.Allocator, body: []const u8, origin: []const u8, context: *Context) !void {
    const Request = struct { serviceToken: []const u8, patch: account_preferences.Patch = .{} };
    const request = std.json.parseFromSliceLeaky(Request, a, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return error.InvalidRequest,
    };
    const records = context.records orelse return error.PreferencesUnavailable;
    const owner = auth.admitOwner(a, context.io, context.settings_auth, request.serviceToken) catch |err| switch (err) {
        error.OutOfMemory => return err,
        // web and iOS still authorize settings with the jam join method
        else => try auth.admitOwner(a, context.io, context.auth_config, request.serviceToken),
    };
    const store: account_preferences.Preferences = .{ .pool = records.pool };
    const value = if (request.patch.empty()) try store.read(a, owner.actor) else try store.merge(a, owner.actor, request.patch);
    http(conn, a, 200, try a.print("{{\"preferences\":{s}}}", .{value}), origin);
}

fn listenersStation(url: []const u8) ?*const radio_station.Station {
    const slug = std.mem.cutSuffix(u8, std.mem.cutPrefix(u8, url, "/v1/radio/") orelse return null, "/listeners") orelse return null;
    return radio_station.get(slug);
}

/// How many are tuned in to a station. A playing player posts every so often to be counted.
fn listeners(conn: *websocket.Conn, a: std.mem.Allocator, method: []const u8, body: []const u8, origin: []const u8, context: *Context, station: *const radio_station.Station) !void {
    const Beat = struct { session: []const u8 };
    const count = if (std.mem.eql(u8, method, "GET")) try context.radio.count(a, station) else if (std.mem.eql(u8, method, "POST") and body.len <= 8192) blk: {
        const beat = std.json.parseFromSliceLeaky(Beat, a, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
            error.OutOfMemory => return err,
            else => return error.InvalidRequest,
        };
        if (beat.session.len != 36) return error.InvalidRequest;
        for (beat.session) |byte| if (!std.ascii.isHex(byte) and byte != '-') return error.InvalidRequest;
        break :blk try context.radio.beat(a, beat.session, station);
    } else return error.InvalidRequest;
    http(conn, a, 200, try a.print("{{\"count\":{d}}}", .{count}), origin);
}

const terms_required =
    \\{"error":"TermsRequired","message":"accept plyr.fm's updated terms to upload. sign in at plyr.fm to read and accept them."}
;

/// Which terms version the account accepted last, and the current one. With
/// `accept`, first records that the account accepts that (current) version.
fn termsStatus(conn: *websocket.Conn, a: std.mem.Allocator, body: []const u8, origin: []const u8, context: *Context) !void {
    const Request = struct { serviceToken: []const u8, accept: ?[]const u8 = null, source: account_terms.Source = .web };
    const request = std.json.parseFromSliceLeaky(Request, a, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return error.InvalidRequest,
    };
    const records = context.records orelse return error.TermsUnavailable;
    const owner = auth.admitOwner(a, context.io, context.settings_auth, request.serviceToken) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => try auth.admitOwner(a, context.io, context.auth_config, request.serviceToken),
    };
    const store: account_terms.Terms = .{ .pool = records.pool };
    if (request.accept) |version| {
        try store.accept(owner.actor, version, request.source);
        std.log.info("terms {s} accepted ({s})", .{ version, @tagName(request.source) });
    }
    http(conn, a, 200, try std.json.Stringify.valueAlloc(a, try store.status(a, owner.actor), .{}), origin);
}

/// Who is in a jam and what's on, for someone it lets in who hasn't come in yet. It asks for the same proof as joining.
fn door(conn: *websocket.Conn, a: std.mem.Allocator, body: []const u8, origin: []const u8, context: *Context) !void {
    const Request = struct { host: []const u8, key: []const u8, serviceToken: []const u8, delegationToken: []const u8 };
    const request = std.json.parseFromSliceLeaky(Request, a, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return error.InvalidRequest,
    };
    const admission = auth.admit(a, context.io, context.auth_config, request.host, request.key, request.serviceToken, request.delegationToken) catch |err|
        return denied(conn, a, origin, context, request.host, request.key, err);
    const here = try context.people.vouch(a, admission.room, &.{});
    if (here.ended) return refuseEnded(conn, a, here, origin);
    // a jam that went quiet long enough to leave Redis is over until its host is back
    var snapshot = (try context.store.read(a, admission.room)) orelse return error.RoomNotStarted;
    defer snapshot.deinit();
    const state = snapshot.state;
    if (state.personal != null) return error.AccessDenied;
    http(conn, a, 200, try std.json.Stringify.valueAlloc(a, .{
        .people = here.people,
        .count = here.count,
        .away = here.away,
        .track = if (state.index < state.queue.len) state.queue[state.index].id else null,
        .playing = state.playing,
    }, .{}), origin);
}

/// Which jam an account hosts now, asked by that account: `hosting` with its key, `none`, or `unknown`. Only the first
/// two say that their other jams are over.
fn hosting(conn: *websocket.Conn, a: std.mem.Allocator, body: []const u8, origin: []const u8, context: *Context) !void {
    const Request = struct { serviceToken: []const u8 };
    const request = std.json.parseFromSliceLeaky(Request, a, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return error.InvalidRequest,
    };
    const owner = try auth.admitOwner(a, context.io, context.auth_config, request.serviceToken);
    http(conn, a, 200, switch (try context.people.hosting(a, owner.actor)) {
        .unknown => "{\"state\":\"unknown\"}",
        .none => "{\"state\":\"none\"}",
        .jam => |key| try std.json.Stringify.valueAlloc(a, .{ .state = "hosting", .key = key }, .{}),
    }, origin);
}

fn join(conn: *websocket.Conn, a: std.mem.Allocator, body: []const u8, origin: []const u8, context: *Context, personal_join: bool) !void {
    const Initial = struct { queue: []model.Track, index: u32 = 0, playing: bool = false, positionMs: u64 = 0, recordsVersion: ?u32 = null, personal: ?protocol.Personal = null };
    const Request = struct {
        host: []const u8 = "",
        key: []const u8 = "",
        serviceToken: []const u8,
        delegationToken: []const u8 = "",
        clientId: ?[]const u8 = null,
        /// what the "play on" list calls this client, like "Mac · Chrome"
        device: []const u8 = "",
        resumePlaying: bool = false,
        initial: ?Initial = null,
    };
    const request = std.json.parseFromSliceLeaky(Request, a, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return error.InvalidRequest,
    };
    if (personal_join and !model.boundedId(request.clientId orelse "")) return error.InvalidClient;
    const admission = if (personal_join) try auth.admitOwner(a, context.io, context.auth_config, request.serviceToken) else auth.admit(a, context.io, context.auth_config, request.host, request.key, request.serviceToken, request.delegationToken) catch |err|
        return denied(conn, a, origin, context, request.host, request.key, err);
    var client: ?protocol.Client = null;
    if (personal_join) {
        var bytes: [16]u8 = undefined;
        context.io.random(&bytes);
        client = .{ .id = request.clientId.?, .connection = try a.print("{x}", .{bytes}), .resumePlaying = request.resumePlaying, .label = if (protocol.deviceLabel(request.device)) request.device else "" };
    }
    var snapshot = try context.store.read(a, admission.room);
    defer if (snapshot) |*value| value.deinit();
    if (snapshot == null) if (context.records) |*records| {
        if (!personal_join) {
            snapshot = restoreRoom(a, context, records, admission.room);
        } else if (try records.load(a, admission.actor)) |json| {
            const recorded = std.json.parseFromSliceLeaky(model.State, a, json, .{ .ignore_unknown_fields = true, .allocate = .alloc_always }) catch null;
            if (recorded) |state| snapshot = context.store.restore(a, admission.room, state) catch |err| switch (err) {
                error.InvalidRoom => null,
                else => return err,
            };
        }
    };
    if (!personal_join) {
        const here = try context.people.vouch(a, admission.room, &.{});
        // one nobody has heard of is new, and its host is starting it
        if (here.ended and (snapshot != null or !std.mem.eql(u8, admission.actor, admission.host))) return refuseEnded(conn, a, here, origin);
    }
    if (snapshot == null) {
        if (!std.mem.eql(u8, admission.actor, admission.host)) return error.RoomNotStarted;
        const initial = request.initial orelse if (personal_join) Initial{ .queue = &.{} } else return error.RoomNotStarted;
        const queue = if (personal_join) initial.queue else try model.named(a, &.{}, initial.queue, admission.host, initial.recordsVersion != null) orelse return error.InvalidRequest;
        var bytes: [16]u8 = undefined;
        context.io.random(&bytes);
        const epoch = try a.print("{x}", .{bytes});
        if (!personal_join) try context.people.start(a, admission.room);
        snapshot = context.store.createAt(a, admission.room, .{
            .epoch = epoch,
            .revision = 0,
            .queue = queue,
            .index = initial.index,
            .occurrence = if (initial.queue.len == 0) 0 else 1,
            .playing = initial.playing,
            .positionMs = initial.positionMs,
            .updatedAtMs = 0,
            .recordsVersion = if (personal_join) null else initial.recordsVersion,
            .personal = if (personal_join) blk: {
                var value = initial.personal orelse protocol.Personal{ .explicitEnd = @intCast(initial.queue.len) };
                value.output = if (initial.playing) .{ .clientId = client.?.id, .connectionId = client.?.connection } else null;
                value.devices = &.{};
                value.disconnected = false;
                break :blk value;
            } else null,
        }) catch |err| switch (err) {
            error.InvalidRoom => return error.InvalidRequest,
            else => return err,
        };
    }
    if ((snapshot.?.state.personal != null) != personal_join) return error.AccessDenied;
    const token = try context.tickets.issueForClient(a, admission, origin, client);
    http(conn, a, 200, try std.json.Stringify.valueAlloc(a, .{ .ticket = token, .connectionId = if (client) |value| value.connection else null }, .{}), origin);
}

/// The jam is over for good, and its host may have another one on.
fn refuseEnded(conn: *websocket.Conn, a: std.mem.Allocator, room: jam_people.Room, origin: []const u8) !void {
    http(conn, a, 409, try std.json.Stringify.valueAlloc(a, .{ .@"error" = "JamEnded", .moved = room.moved }, .{}), origin);
}

/// Refused by the host's account. An old link still leads on to where they are now, also once they've cleared that jam away.
fn denied(conn: *websocket.Conn, a: std.mem.Allocator, origin: []const u8, context: *Context, host: []const u8, key: []const u8, err: anyerror) !void {
    switch (err) {
        error.AccessDenied => {},
        else => return err,
    }
    const here = try context.people.vouch(a, try auth.jamRoom(a, context.auth_config, host, key), &.{});
    if (!here.ended) return err;
    return refuseEnded(conn, a, here, origin);
}

/// A Jam room that left Redis comes back from its last saved state. A missing
/// table or a bad row falls back to the host's one-track seed, never a failed join.
fn restoreRoom(a: std.mem.Allocator, context: *Context, records: *queue_record.Records, room: []const u8) ?room_store.Snapshot {
    const json = records.loadRoom(a, room) catch |err| {
        std.log.warn("Jam room record read failed: {s}", .{@errorName(err)});
        return null;
    } orelse return null;
    const state = std.json.parseFromSliceLeaky(model.State, a, json, .{ .ignore_unknown_fields = true, .allocate = .alloc_always }) catch return null;
    if (state.personal != null) return null;
    return context.store.restore(a, room, state) catch |err| {
        std.log.warn("Jam room restore failed: {s}", .{@errorName(err)});
        return null;
    };
}

fn http(conn: *websocket.Conn, a: std.mem.Allocator, status: u16, body: []const u8, origin: []const u8) void {
    response_status = status;
    const headers = a.print("HTTP/1.1 {d} OK\r\nContent-Type: application/json\r\nContent-Length: {d}\r\nConnection: close\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: {s}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: content-type\r\n\r\n", .{ status, body.len, origin }) catch return;
    var buffer: [4096]u8 = undefined;
    var writer = conn.stream.writer(conn.io, &buffer);
    writer.interface.writeAll(headers) catch return;
    writer.interface.writeAll(body) catch return;
    writer.interface.flush() catch return;
}

fn query(url: []const u8, key: []const u8) ?[]const u8 {
    const start = (std.mem.findScalar(u8, url, '?') orelse return null) + 1;
    var parts = std.mem.splitScalar(u8, url[start..], '&');
    while (parts.next()) |part| {
        const equal = std.mem.findScalar(u8, part, '=') orelse continue;
        if (std.mem.eql(u8, part[0..equal], key)) return part[equal + 1 ..];
    }
    return null;
}
fn env(key: [:0]const u8) ?[]const u8 {
    const value = std.c.getenv(key) orelse return null;
    return std.mem.span(value);
}

fn upload(conn: *websocket.Conn, a: std.mem.Allocator, body: []const u8, origin: []const u8, context: *Context, settings: upload_admission.Settings, kind: enum { authorize, inspect, legacy_gated, versions }) !void {
    http(conn, a, 200, switch (kind) {
        .inspect => try std.json.Stringify.valueAlloc(a, .{ .state = @tagName(try upload_inspection.inspect(a, context.io, settings, body)) }, .{}),
        .authorize => try upload_admission.authorize(a, context.io, settings, body),
        .legacy_gated => try upload_admission.authorizeLegacy(a, context.io, settings, body),
        .versions => try track_versions.authorize(a, context.io, settings, .{ .pool = (context.records orelse return error.VersionsUnavailable).pool }, body),
    }, origin);
}

/// One state PostgreSQL refuses must not keep the rest of its batch from being saved.
fn saveAll(records: *queue_record.Records, kind: queue_record.Records.Kind, entries: []const queue_record.Records.Entry, now_ms: i64) !void {
    records.save(allocator, kind, entries, now_ms) catch |refused| switch (refused) {
        error.PG => for (entries) |entry| records.save(allocator, kind, &.{entry}, now_ms) catch |err| switch (err) {
            error.PG => std.log.warn("PostgreSQL refused a queue record", .{}),
            else => return err,
        },
        else => return refused,
    };
}

/// Where an account's sound went: moved to another device, or stopped because the playing one dropped.
fn outputEvent(event: []const u8, quiet: bool) void {
    const span = logfire.span("playback.output", .{});
    defer span.end();
    span.setAttribute("output.event", event);
    span.setAttribute("output.idle", quiet);
}

fn idle(now: i64, last_message_ms: i64) bool {
    return now - last_message_ms > idle_timeout_ms;
}

test "a peer that stops pinging is released after the idle timeout" {
    try std.testing.expect(!idle(100_000, 100_000 - 10_000));
    try std.testing.expect(!idle(100_000, 100_000 - idle_timeout_ms));
    try std.testing.expect(idle(100_000, 100_000 - idle_timeout_ms - 1));
}
