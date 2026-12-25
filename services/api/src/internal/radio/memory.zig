//! What the stations people are tuned to need to answer, held in memory. A
//! period's rotation and anchor never change once pinned, so they are read
//! once; the tracks in them do (a takedown, a like), so those are reread
//! every `refresh_us` while anyone is asking. The playhead is not kept: it is
//! worked out from the clock on every request.
//!
//! The pins in Postgres stay the authority. A restart or a second machine
//! reads the same ones and plays the same loop.

const std = @import("std");
const clock = @import("clock.zig");
const store_module = @import("store.zig");
const live = @import("live.zig");
const station_module = @import("station.zig");
const Entry = @import("sampler.zig").Entry;
const Service = @import("service.zig").Service;

const log = std.log.scoped(.radio_memory);

/// no longer than the `max-age` on the answer, so a takedown leaves the loop
/// about as fast as when every request read the database
pub const refresh_us: i64 = 2 * std.time.us_per_s;
/// tracks this old mean the refresher isn't keeping up: a request rereads them itself
const late_us: i64 = 10 * std.time.us_per_s;
/// how long the last good read keeps a station on the air while the database can't answer
const stale_us: i64 = 5 * 60 * std.time.us_per_s;
/// a loop nobody asked for in this long stops being refreshed
const idle_us: i64 = 2 * 60 * std.time.us_per_s;
/// a station with nothing to play isn't pinned, so look again for a first track
const empty_us: i64 = 30 * std.time.us_per_s;
/// loops are per station and length: five stations at the usual lengths fit,
/// and asking for every length can't fill a 256 MB machine
pub const max_loops = 12;

pub const Governing = struct {
    rotation: []const Entry,
    anchor_us: i64,
    /// what aired before, which plays on until `anchor_us`
    previous: []const Entry = &.{},
    previous_anchor_us: i64 = 0,
};

pub const ByUri = std.StringHashMapUnmanaged(store_module.Hydrated);

const Loop = struct {
    arena: std.heap.ArenaAllocator,
    request: Service.Request,
    period: i64,
    governing: Governing,
    loaded_us: i64,
    /// counts loops as they are read; see `Tracks.serial`
    serial: u64 = 0,
    asked_us: i64,
    /// when someone last asked with the broadcast included
    asked_live_us: ?i64,
    readers: usize = 0,
    dropped: bool = false,

    fn current(self: *const Loop, now_us: i64) bool {
        if (self.period != clock.periodIndex(now_us)) return false;
        return self.governing.rotation.len > 0 or now_us - self.loaded_us < empty_us;
    }
};

const Tracks = struct {
    arena: std.heap.ArenaAllocator,
    by_uri: ByUri,
    loaded_us: i64,
    /// the newest loop whose songs are in here
    serial: u64 = 0,
    readers: usize = 0,
    dropped: bool = false,
};

/// One loop and the tracks in it, unchanged until `release`.
pub const Held = struct {
    loop: *Loop,
    tracks: *Tracks,

    pub fn governing(self: Held) Governing {
        return self.loop.governing;
    }

    pub fn byUri(self: Held) *const ByUri {
        return &self.tracks.by_uri;
    }
};

pub const Memory = struct {
    allocator: std.mem.Allocator,
    io: std.Io,
    /// guards the fields below; never held across a database read
    mutex: std.Io.Mutex = .init,
    loops: [max_loops]?*Loop = @splat(null),
    tracks: ?*Tracks = null,
    serial: u64 = 0,
    /// after a failed read, when a request may try again
    retry_us: i64 = std.math.minInt(i64),
    /// held across database reads, so a cold station is read once however many ask
    loading: std.Io.Mutex = .init,

    pub fn init(allocator: std.mem.Allocator, io: std.Io) Memory {
        return .{ .allocator = allocator, .io = io };
    }

    pub fn deinit(self: *Memory) void {
        for (&self.loops) |*slot| self.replaceLoop(slot, null);
        self.replaceTracks(null);
    }

    /// The loop for `request`, from memory when it is there.
    pub fn acquire(self: *Memory, service: Service, request: Service.Request, now_us: i64) !Held {
        if (self.hold(request, now_us, late_us)) |held| return held;
        if (!self.loading.tryLock()) {
            // a read is on its way but slow, and the station needn't stop for it
            if (self.holdStale(request, now_us)) |held| return held;
            self.loading.lockUncancelable(self.io);
        }
        defer self.loading.unlock(self.io);
        // another request may have read it while this one waited
        if (self.hold(request, now_us, late_us)) |held| return held;
        const waiting = blk: {
            self.mutex.lockUncancelable(self.io);
            defer self.mutex.unlock(self.io);
            break :blk now_us < self.retry_us;
        };
        if (waiting) if (self.holdStale(request, now_us)) |held| return held;
        self.read(service, request, now_us) catch |err| {
            self.mutex.lockUncancelable(self.io);
            self.retry_us = now_us + refresh_us;
            self.mutex.unlock(self.io);
            // the old loop playing on beats dead air
            return self.holdStale(request, now_us) orelse err;
        };
        return self.hold(request, now_us, late_us) orelse error.IndexUnavailable;
    }

    pub fn release(self: *Memory, held: Held) void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        held.loop.readers -= 1;
        if (held.loop.dropped and held.loop.readers == 0) self.destroyLoop(held.loop);
        held.tracks.readers -= 1;
        if (held.tracks.dropped and held.tracks.readers == 0) self.destroyTracks(held.tracks);
    }

    /// Rereads what is being listened to and lets go of what isn't.
    pub fn refresh(self: *Memory, service: Service, now_us: i64) !void {
        self.loading.lockUncancelable(self.io);
        defer self.loading.unlock(self.io);
        var due: [max_loops]Service.Request = undefined;
        var due_len: usize = 0;
        var any = false;
        {
            self.mutex.lockUncancelable(self.io);
            defer self.mutex.unlock(self.io);
            for (&self.loops) |*slot| {
                const loop = slot.* orelse continue;
                if (now_us - loop.asked_us >= idle_us) {
                    self.replaceLoop(slot, null);
                    continue;
                }
                any = true;
                if (loop.current(now_us)) continue;
                due[due_len] = loop.request;
                due_len += 1;
            }
            if (!any) self.replaceTracks(null);
        }
        if (!any) return;
        // one station's failure doesn't stop the others' tracks being reread
        var failed: ?anyerror = null;
        for (due[0..due_len]) |request| self.readLoop(service, request, now_us) catch |err| {
            failed = err;
        };
        try self.readTracks(service, now_us);
        if (failed) |err| return err;
    }

    /// Whether anyone asked for this station's broadcast lately.
    pub fn wantsLive(self: *Memory, slug: []const u8, now_us: i64) bool {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        for (self.loops) |slot| {
            const loop = slot orelse continue;
            if (!std.mem.eql(u8, loop.request.station.slug, slug)) continue;
            if (loop.asked_live_us) |asked| if (now_us - asked < idle_us) return true;
        }
        return false;
    }

    fn hold(self: *Memory, request: Service.Request, now_us: i64, max_age_us: i64) ?Held {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const loop = (self.find(request) orelse return null).*.?;
        // before anything else: a loop that has to be read again is still wanted
        loop.asked_us = @max(loop.asked_us, now_us);
        if (!request.catalog_only) loop.asked_live_us = now_us;
        if (!loop.current(now_us)) return null;
        return self.holdWith(loop, now_us, max_age_us);
    }

    /// Whatever there is for `request`, even the last period's loop.
    fn holdStale(self: *Memory, request: Service.Request, now_us: i64) ?Held {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        return self.holdWith((self.find(request) orelse return null).*.?, now_us, stale_us);
    }

    fn holdWith(self: *Memory, loop: *Loop, now_us: i64, max_age_us: i64) ?Held {
        const tracks = self.tracks orelse return null;
        if (tracks.serial < loop.serial or now_us - tracks.loaded_us >= max_age_us) return null;
        loop.readers += 1;
        tracks.readers += 1;
        return .{ .loop = loop, .tracks = tracks };
    }

    fn find(self: *Memory, request: Service.Request) ?*?*Loop {
        for (&self.loops) |*slot| {
            const loop = slot.* orelse continue;
            if (loop.request.station == request.station and loop.request.size == request.size) return slot;
        }
        return null;
    }

    fn read(self: *Memory, service: Service, request: Service.Request, now_us: i64) !void {
        const have = blk: {
            self.mutex.lockUncancelable(self.io);
            defer self.mutex.unlock(self.io);
            const slot = self.find(request) orelse break :blk false;
            break :blk slot.*.?.current(now_us);
        };
        if (!have) try self.readLoop(service, request, now_us);
        try self.readTracks(service, now_us);
    }

    fn readLoop(self: *Memory, service: Service, request: Service.Request, now_us: i64) !void {
        const loop = try self.allocator.create(Loop);
        loop.* = .{
            .arena = .init(self.allocator),
            .request = request,
            .period = clock.periodIndex(now_us),
            .governing = undefined,
            .loaded_us = now_us,
            .asked_us = now_us,
            .asked_live_us = if (request.catalog_only) null else now_us,
        };
        errdefer self.destroyLoop(loop);
        // drawing a rotation reads the whole catalog; only its result is kept
        var scratch: std.heap.ArenaAllocator = .init(self.allocator);
        defer scratch.deinit();
        const read_governing = try service.stationClock(scratch.allocator(), request, now_us);
        const arena = loop.arena.allocator();
        loop.governing = .{
            .rotation = try copyEntries(arena, read_governing.rotation),
            .anchor_us = read_governing.anchor_us,
            .previous = try copyEntries(arena, read_governing.previous),
            .previous_anchor_us = read_governing.previous_anchor_us,
        };

        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const slot = self.find(request) orelse self.roomForOne();
        if (slot.*) |old| if (old.request.station == request.station and old.request.size == request.size) {
            // being reread isn't being asked for
            loop.asked_us = old.asked_us;
            loop.asked_live_us = old.asked_live_us;
        };
        self.serial += 1;
        loop.serial = self.serial;
        self.replaceLoop(slot, loop);
    }

    /// An empty slot, else the one asked for longest ago.
    fn roomForOne(self: *Memory) *?*Loop {
        var oldest = &self.loops[0];
        for (&self.loops) |*slot| {
            const loop = slot.* orelse return slot;
            if (loop.asked_us < oldest.*.?.asked_us) oldest = slot;
        }
        return oldest;
    }

    /// Every held loop's tracks in one query.
    fn readTracks(self: *Memory, service: Service, now_us: i64) !void {
        const tracks = try self.allocator.create(Tracks);
        tracks.* = .{ .arena = .init(self.allocator), .by_uri = .empty, .loaded_us = now_us };
        errdefer self.destroyTracks(tracks);
        const arena = tracks.arena.allocator();

        var scratch: std.heap.ArenaAllocator = .init(self.allocator);
        defer scratch.deinit();
        var wanted: std.array_hash_map.String(void) = .empty;
        {
            self.mutex.lockUncancelable(self.io);
            defer self.mutex.unlock(self.io);
            tracks.serial = self.serial;
            for (self.loops) |slot| {
                const loop = slot orelse continue;
                for ([_][]const Entry{ loop.governing.rotation, loop.governing.previous }) |entries| for (entries) |entry| {
                    if (wanted.contains(entry.uri)) continue;
                    try wanted.put(scratch.allocator(), try scratch.allocator().dupe(u8, entry.uri), {});
                };
            }
        }
        const hydrated = if (wanted.count() == 0) &.{} else try service.store.tracks(arena, service.collections, wanted.keys());
        for (hydrated) |value| try tracks.by_uri.put(arena, value.value.record.uri, value);

        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        self.replaceTracks(tracks);
    }

    fn replaceLoop(self: *Memory, slot: *?*Loop, loop: ?*Loop) void {
        if (slot.*) |old| {
            old.dropped = true;
            if (old.readers == 0) self.destroyLoop(old);
        }
        slot.* = loop;
    }

    fn replaceTracks(self: *Memory, tracks: ?*Tracks) void {
        if (self.tracks) |old| {
            old.dropped = true;
            if (old.readers == 0) self.destroyTracks(old);
        }
        self.tracks = tracks;
    }

    fn destroyLoop(self: *Memory, loop: *Loop) void {
        loop.arena.deinit();
        self.allocator.destroy(loop);
    }

    fn destroyTracks(self: *Memory, tracks: *Tracks) void {
        tracks.arena.deinit();
        self.allocator.destroy(tracks);
    }
};

pub fn copyEntries(arena: std.mem.Allocator, entries: []const Entry) ![]Entry {
    const copies = try arena.alloc(Entry, entries.len);
    for (entries, copies) |entry, *copy| copy.* = .{
        .uri = try arena.dupe(u8, entry.uri),
        .owner_did = try arena.dupe(u8, entry.owner_did),
        .duration_seconds = entry.duration_seconds,
    };
    return copies;
}

/// Keeps the stations people are tuned to, and their broadcasts, read ahead.
/// A broadcaster that takes seconds to answer must not hold up the tracks.
pub fn spawnBeside(io: std.Io, service: Service) void {
    spawn(keepRead, .{ io, service });
    for (&station_module.stations) |*station| if (station.live) |source| spawn(keepProbed, .{ io, service, station.slug, source });
}

fn spawn(comptime work: anytype, args: anytype) void {
    // without it requests still read for themselves
    const thread = std.Thread.spawn(.{}, work, args) catch |err| return log.err("radio not read ahead, thread spawn failed: {}", .{err});
    thread.detach();
}

fn keepRead(io: std.Io, service: Service) void {
    var failing = false;
    while (true) {
        if (service.memory.refresh(service, std.Io.Timestamp.now(io, .real).toMicroseconds())) {
            failing = false;
        } else |err| {
            if (!failing) log.warn("radio not reread, playing on from memory: {}", .{err});
            failing = true;
        }
        io.sleep(.fromMicroseconds(refresh_us), .awake) catch return;
    }
}

fn keepProbed(io: std.Io, service: Service, slug: []const u8, source: station_module.LiveSource) void {
    while (true) {
        if (service.memory.wantsLive(slug, std.Io.Timestamp.now(io, .real).toMicroseconds())) service.probe.refresh(source);
        io.sleep(.fromMicroseconds(live.cache_us), .awake) catch return;
    }
}
