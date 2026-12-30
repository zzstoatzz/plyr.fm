//! Who is in a jam, in the order they came in, and which jam an account is in. Every server vouches for the people
//! connected to it. Someone nobody vouches for is away `away_after_ms` later: a phone in a pocket hasn't left, so they
//! stay in the jam until they leave it, come into another one, or have been away for `kept_ms`.

const std = @import("std");
const redis = @import("redis");
const ConnectionConfig = @import("../redis/connection_config.zig").ConnectionConfig;

/// how often a server vouches for its people, and so how soon everyone hears of a change
pub const vouch_every_ms = 1_000;
const away_after_ms = 5 * vouch_every_ms;
/// how long someone away is still in the jam
const kept_ms = 30 * std.time.ms_per_min;
/// people named to a room; past this it only learns how many there are
const max_named = 50;
/// how long a jam's look outlasts its last person: as long as the store keeps a quiet jam
const look_kept_ms = std.time.ms_per_day;

/// How the jam's page draws its people. The host picks; faces unless they do.
pub const Look = enum { faces, marbles };

pub const Room = struct {
    people: []const []const u8,
    count: usize,
    /// those of `people` who aren't connected right now
    away: []const []const u8 = &.{},
    look: Look = .faces,

    pub fn eql(self: Room, other: Room) bool {
        return self.look == other.look and self.count == other.count and same(self.people, other.people) and same(self.away, other.away);
    }
    fn same(mine: []const []const u8, theirs: []const []const u8) bool {
        if (mine.len != theirs.len) return false;
        for (mine, theirs) |a, b| if (!std.mem.eql(u8, a, b)) return false;
        return true;
    }
};

pub const People = struct {
    allocator: std.mem.Allocator,
    io: std.Io,
    config: ConnectionConfig,
    client: ?redis.Client = null,
    /// one connection, one question at a time
    mutex: std.Io.Mutex = .init,

    pub fn init(allocator: std.mem.Allocator, io: std.Io, url: []const u8) !People {
        return .{ .allocator = allocator, .io = io, .config = try ConnectionConfig.parse(allocator, url) };
    }
    pub fn deinit(self: *People) void {
        if (self.client) |*client| client.close();
        self.config.deinit();
    }

    /// Says `here` are still in the room and answers with everyone who is, on any server. With nobody `here` it only asks.
    pub fn vouch(self: *People, arena: std.mem.Allocator, room: []const u8, here: []const []const u8) !Room {
        const live = try arena.print("plyr:next:jam-people:{s}", .{room});
        const came = try arena.print("{s}:came", .{live});
        const head = [_][]const u8{ "EVAL", vouch_script, "3", live, came, try lookKey(arena, room), std.fmt.comptimePrint("{d}", .{away_after_ms}), std.fmt.comptimePrint("{d}", .{kept_ms}), std.fmt.comptimePrint("{d}", .{max_named - 1}), std.fmt.comptimePrint("{d}", .{look_kept_ms}), room };
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const reply = try self.ask(try std.mem.concat(arena, []const u8, &.{ &head, here }));
        if (reply != .array or reply.array.len != 4 or reply.array[0] != .integer) return error.InvalidRedisReply;
        const look = try text(reply.array[3]);
        return .{
            .people = try names(arena, reply.array[1]),
            .away = try names(arena, reply.array[2]),
            .count = std.math.cast(usize, reply.array[0].integer) orelse return error.InvalidRedisReply,
            .look = std.meta.stringToEnum(Look, look orelse "") orelse .faces,
        };
    }

    /// Someone came in on purpose. An account is in one jam at a time, so it's no longer in the one it was away from.
    pub fn enter(self: *People, arena: std.mem.Allocator, room: []const u8, did: []const u8) !void {
        const live = try arena.print("plyr:next:jam-people:{s}", .{room});
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        _ = try self.ask(&.{ "EVAL", enter_script, "3", try accountKey(arena, did), live, try arena.print("{s}:came", .{live}), room, did, std.fmt.comptimePrint("{d}", .{kept_ms}), std.fmt.comptimePrint("{d}", .{away_after_ms}) });
    }

    /// Someone left on purpose.
    pub fn leave(self: *People, arena: std.mem.Allocator, room: []const u8, did: []const u8) !void {
        const live = try arena.print("plyr:next:jam-people:{s}", .{room});
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        _ = try self.ask(&.{ "EVAL", leave_script, "3", try accountKey(arena, did), live, try arena.print("{s}:came", .{live}), room, did });
    }

    /// The jam each account is in, in the order asked; null for one that isn't in any.
    pub fn rooms(self: *People, arena: std.mem.Allocator, dids: []const []const u8) ![]const ?[]const u8 {
        if (dids.len == 0) return &.{};
        const command = try arena.alloc([]const u8, dids.len + 1);
        command[0] = "MGET";
        for (dids, command[1..]) |did, *key| key.* = try accountKey(arena, did);
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const reply = try self.ask(command);
        if (reply != .array or reply.array.len != dids.len) return error.InvalidRedisReply;
        const found = try arena.alloc(?[]const u8, dids.len);
        for (found, reply.array) |*room, value| room.* = if (try text(value)) |bytes| try arena.dupe(u8, bytes) else null;
        return found;
    }

    /// The host's pick, for everyone in the room to hear at the next vouch.
    pub fn pick(self: *People, arena: std.mem.Allocator, room: []const u8, look: Look) !void {
        const key = try lookKey(arena, room);
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        _ = try self.ask(&.{ "SET", key, @tagName(look), "PX", std.fmt.comptimePrint("{d}", .{look_kept_ms}) });
    }

    fn accountKey(arena: std.mem.Allocator, did: []const u8) ![]const u8 {
        return arena.print("plyr:next:jam-of:{s}", .{did});
    }

    fn lookKey(arena: std.mem.Allocator, room: []const u8) ![]const u8 {
        return arena.print("plyr:next:jam-people:{s}:look", .{room});
    }

    /// What it answers is only good until the next question, so ask and read under the lock.
    fn ask(self: *People, command: []const []const u8) !redis.Value {
        if (self.client == null) self.client = try self.config.connect(self.io, self.allocator);
        const reply = self.client.?.sendCommand(command) catch |err| {
            self.client.?.close();
            self.client = null;
            return err;
        };
        return if (reply == .err) error.InvalidRedisReply else reply;
    }
};

fn text(value: redis.Value) !?[]const u8 {
    return switch (value) {
        .nil => null,
        .bulk => |bytes| bytes,
        .string => |bytes| bytes,
        else => error.InvalidRedisReply,
    };
}
fn names(arena: std.mem.Allocator, value: redis.Value) ![]const []const u8 {
    if (value != .array) return error.InvalidRedisReply;
    const people = try arena.alloc([]const u8, value.array.len);
    for (people, value.array) |*person, item| person.* = try arena.dupe(u8, try text(item) orelse return error.InvalidRedisReply);
    return people;
}

// Two sorted sets of people: until when each counts as connected, and when each came in. Redis's clock decides both.
// The third key is the host's pick, kept as long as anyone comes back within a day. Each account also has a key of its
// own naming the jam it's in; being connected keeps that alive, and only `enter` points it at another jam.
const vouch_script =
    \\local t = redis.call('TIME')
    \\local now = t[1] * 1000 + math.floor(t[2] / 1000)
    \\for i = 6, #ARGV do
    \\  redis.call('ZADD', KEYS[1], string.format('%d', now + ARGV[1]), ARGV[i])
    \\  redis.call('ZADD', KEYS[2], 'NX', string.format('%d', now), ARGV[i])
    \\  local mine = 'plyr:next:jam-of:' .. ARGV[i]
    \\  local at = redis.call('GET', mine)
    \\  if not at or at == ARGV[5] then redis.call('SET', mine, ARGV[5], 'PX', ARGV[2]) end
    \\end
    \\for _, gone in ipairs(redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', string.format('%d', now - ARGV[2]))) do
    \\  redis.call('ZREM', KEYS[1], gone)
    \\  redis.call('ZREM', KEYS[2], gone)
    \\end
    \\if #ARGV > 5 then
    \\  redis.call('PEXPIRE', KEYS[1], ARGV[1] + ARGV[2])
    \\  redis.call('PEXPIRE', KEYS[2], ARGV[1] + ARGV[2])
    \\  redis.call('PEXPIRE', KEYS[3], ARGV[4])
    \\end
    \\local people, away = redis.call('ZRANGE', KEYS[2], 0, ARGV[3]), {}
    \\for _, person in ipairs(people) do
    \\  if tonumber(redis.call('ZSCORE', KEYS[1], person) or 0) <= now then away[#away + 1] = person end
    \\end
    \\return {redis.call('ZCARD', KEYS[2]), people, away, redis.call('GET', KEYS[3])}
;

const enter_script =
    \\local before = redis.call('GET', KEYS[1])
    \\if before and before ~= ARGV[1] then
    \\  redis.call('ZREM', 'plyr:next:jam-people:' .. before, ARGV[2])
    \\  redis.call('ZREM', 'plyr:next:jam-people:' .. before .. ':came', ARGV[2])
    \\end
    \\redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[3])
    \\local t = redis.call('TIME')
    \\local now = t[1] * 1000 + math.floor(t[2] / 1000)
    \\redis.call('ZADD', KEYS[2], string.format('%d', now + ARGV[4]), ARGV[2])
    \\redis.call('ZADD', KEYS[3], 'NX', string.format('%d', now), ARGV[2])
    \\redis.call('PEXPIRE', KEYS[2], ARGV[3] + ARGV[4])
    \\redis.call('PEXPIRE', KEYS[3], ARGV[3] + ARGV[4])
    \\return 1
;

const leave_script =
    \\if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('DEL', KEYS[1]) end
    \\redis.call('ZREM', KEYS[2], ARGV[2])
    \\redis.call('ZREM', KEYS[3], ARGV[2])
    \\return 1
;

test "two servers name everyone in a jam in the order they came, and someone nobody vouches for is away until they leave" {
    const url = std.c.getenv("PLYR_ZIG_TEST_REDIS_URL") orelse return error.SkipZigTest;
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var left = try People.init(std.testing.allocator, io, std.mem.span(url));
    defer left.deinit();
    var right = try People.init(std.testing.allocator, io, std.mem.span(url));
    defer right.deinit();
    var random: [16]u8 = undefined;
    io.random(&random);
    const room = try a.print("integration:{x}", .{random});
    // an account's jam is remembered past the end of a run, so every run has its own people
    const zoe = try a.print("did:plc:zoe{x}", .{random});
    const abe = try a.print("did:plc:abe{x}", .{random});

    _ = try left.vouch(a, room, &.{zoe});
    try std.Io.sleep(io, .fromMilliseconds(5), .awake);
    const both = try right.vouch(a, room, &.{abe});
    try std.testing.expect(both.eql(.{ .people = &.{ zoe, abe }, .count = 2 }));
    // the same person on a second server is one person, and keeps their place
    try std.testing.expect(both.eql(try left.vouch(a, room, &.{ abe, zoe })));

    // someone at the door asks without coming in, and hears what the host picked on another server
    try std.testing.expect(both.eql(try right.vouch(a, room, &.{})));
    try left.pick(a, room, .marbles);
    try std.testing.expectEqual(Look.marbles, (try right.vouch(a, room, &.{})).look);
    try left.pick(a, room, .faces);

    // zoe's phone goes to sleep: still in the jam, and away
    const live = try a.print("plyr:next:jam-people:{s}", .{room});
    _ = try right.client.?.sendCommand(&.{ "EVAL", "local t = redis.call('TIME') return redis.call('ZADD', KEYS[1], string.format('%d', t[1] * 1000 - 60000), ARGV[1])", "1", live, zoe });
    const asleep = try right.vouch(a, room, &.{abe});
    try std.testing.expect(asleep.eql(.{ .people = both.people, .count = 2, .away = &.{zoe} }));
    try std.testing.expectEqualStrings(room, (try right.rooms(a, &.{ zoe, "did:plc:nobody" }))[0].?);
    // she wakes up in her old place, then leaves
    try std.testing.expect(both.eql(try left.vouch(a, room, &.{zoe})));
    try left.leave(a, room, zoe);
    try std.testing.expect((try right.vouch(a, room, &.{abe})).eql(.{ .people = &.{abe}, .count = 1 }));
    try std.testing.expectEqual(null, (try right.rooms(a, &.{zoe}))[0]);

    // abe goes into another jam while a tab is still in this one: the account is in the new one, and the tab doesn't take it back
    const other = try a.print("integration:other:{x}", .{random});
    try left.enter(a, other, abe);
    try std.testing.expectEqual(0, (try right.vouch(a, room, &.{})).count);
    _ = try right.vouch(a, room, &.{abe});
    try std.testing.expectEqualStrings(other, (try right.rooms(a, &.{abe}))[0].?);

    // away longer than a jam keeps anyone
    _ = try right.client.?.sendCommand(&.{ "ZADD", live, "1", abe });
    try std.testing.expectEqual(0, (try right.vouch(a, room, &.{})).count);
}
