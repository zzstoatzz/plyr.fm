//! Who is tuned in right now. A player says so every `beat_s` while it plays
//! and is forgotten `gone_after_s` after its last word, so nothing has to say
//! goodbye. Held in memory: one api machine answers every request, and a
//! restart fills back up within a beat.

const std = @import("std");
const Station = @import("station.zig").Station;

/// what players are told to wait between beats
pub const beat_s = 20;
/// two missed beats and a little slack
pub const gone_after_s = 45;
/// past this nobody new is counted, which is also what bounds the memory
const capacity = 1024;
/// faces sent with an answer; `count` still covers everyone
const listed = 24;

const Listener = struct {
    /// a random id the player makes up, so a second beat isn't a second listener
    session: [36]u8,
    station: *const Station,
    did_buffer: [128]u8,
    did_len: u8,
    seen_s: i64,

    fn did(self: *const Listener) ?[]const u8 {
        return if (self.did_len == 0) null else self.did_buffer[0..self.did_len];
    }

    fn at(self: *const Listener, station: *const Station, now_s: i64) bool {
        return self.station == station and !self.gone(now_s);
    }

    fn gone(self: *const Listener, now_s: i64) bool {
        return now_s - self.seen_s >= gone_after_s;
    }
};

pub const Face = struct { did: []const u8 };

pub const Answer = struct {
    /// people once each however many tabs they have open, and every guest
    count: usize,
    listeners: []const Face,
    /// whether this player's account is known, so it needn't prove it every beat
    signed_in: bool = false,
    beat_seconds: u32 = beat_s,
};

pub const Listeners = struct {
    io: std.Io,
    mutex: std.Io.Mutex = .init,
    entries: [capacity]Listener = undefined,
    len: usize = 0,

    /// Counts `session` at `station`, moving it there from any other. `did` is
    /// the account it just proved; null keeps the one proved earlier.
    pub fn beat(self: *Listeners, session: [36]u8, station: *const Station, did: ?[]const u8, now_s: i64) bool {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const entry = self.find(session, now_s) orelse return false;
        entry.station = station;
        entry.seen_s = now_s;
        if (did) |value| if (value.len <= entry.did_buffer.len) {
            @memcpy(entry.did_buffer[0..value.len], value);
            entry.did_len = @intCast(value.len);
        };
        return entry.did() != null;
    }

    pub fn answer(self: *Listeners, arena: std.mem.Allocator, station: *const Station, now_s: i64) !Answer {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        var people: std.array_hash_map.String(void) = .empty;
        var guests: usize = 0;
        for (self.entries[0..self.len]) |*entry| {
            if (!entry.at(station, now_s)) continue;
            const did = entry.did() orelse {
                guests += 1;
                continue;
            };
            const person = try people.getOrPut(arena, did);
            if (!person.found_existing) person.key_ptr.* = try arena.dupe(u8, did);
        }
        const dids = people.keys()[0..@min(people.count(), listed)];
        const faces = try arena.alloc(Face, dids.len);
        for (faces, dids) |*face, did| face.* = .{ .did = did };
        return .{ .count = people.count() + guests, .listeners = faces };
    }

    /// The session's entry, a new one for a new session, or null when full.
    fn find(self: *Listeners, session: [36]u8, now_s: i64) ?*Listener {
        var kept: usize = 0;
        var found: ?usize = null;
        for (self.entries[0..self.len]) |entry| {
            if (entry.gone(now_s)) continue;
            if (std.mem.eql(u8, &entry.session, &session)) found = kept;
            self.entries[kept] = entry;
            kept += 1;
        }
        self.len = kept;
        if (found) |index| return &self.entries[index];
        if (self.len == capacity) return null;
        self.len += 1;
        const entry = &self.entries[self.len - 1];
        entry.session = session;
        entry.did_len = 0;
        return entry;
    }
};

const testing = std.testing;
const station_module = @import("station.zig");

fn testSession(n: u8) [36]u8 {
    return @splat(n);
}

test "a listener counts once, follows its station and is forgotten after silence" {
    var arena_state = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const loved = station_module.get("loved").?;
    const fresh = station_module.get("fresh").?;
    const listeners = try testing.allocator.create(Listeners);
    defer testing.allocator.destroy(listeners);
    listeners.* = .{ .io = testing.io };

    try testing.expect(!listeners.beat(testSession('a'), loved, null, 0));
    try testing.expect(listeners.beat(testSession('b'), loved, "did:plc:ana", 0));
    // a second tab, and a beat that doesn't prove the account again
    try testing.expect(listeners.beat(testSession('c'), loved, "did:plc:ana", 0));
    try testing.expect(listeners.beat(testSession('b'), loved, null, 20));
    const on = try listeners.answer(arena, loved, 20);
    try testing.expectEqual(@as(usize, 2), on.count);
    try testing.expectEqual(@as(usize, 1), on.listeners.len);
    try testing.expectEqualStrings("did:plc:ana", on.listeners[0].did);

    // tuning elsewhere leaves the first station
    _ = listeners.beat(testSession('a'), fresh, null, 30);
    try testing.expectEqual(@as(usize, 1), (try listeners.answer(arena, loved, 30)).count);
    try testing.expectEqual(@as(usize, 1), (try listeners.answer(arena, fresh, 30)).count);

    try testing.expectEqual(@as(usize, 0), (try listeners.answer(arena, loved, 20 + gone_after_s)).count);
    // a session that went quiet has to prove its account again
    try testing.expect(!listeners.beat(testSession('b'), loved, null, 20 + gone_after_s));
}

test "a full house turns new sessions away until someone leaves" {
    const loved = station_module.get("loved").?;
    const listeners = try testing.allocator.create(Listeners);
    defer testing.allocator.destroy(listeners);
    listeners.* = .{ .io = testing.io };
    var session: [36]u8 = @splat('0');
    for (0..capacity) |index| {
        std.mem.writeInt(u64, session[0..8], index, .big);
        _ = listeners.beat(session, loved, null, 0);
    }
    try testing.expectEqual(@as(usize, capacity), listeners.len);
    try testing.expect(!listeners.beat(testSession('x'), loved, "did:plc:late", 1));
    try testing.expect(listeners.beat(testSession('x'), loved, "did:plc:late", gone_after_s));
    try testing.expectEqual(@as(usize, 1), listeners.len);
}
