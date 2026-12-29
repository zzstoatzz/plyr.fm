//! Who is in a jam right now, in the order they came in. Every server vouches for the people connected to it, and
//! someone nobody vouches for lapses `gone_after_ms` later, so leaving, a lost connection and a dead server all look
//! the same and nothing has to say goodbye. It outlasts a reconnect, so a blip doesn't make anyone leave and come back.

const std = @import("std");
const redis = @import("redis");
const ConnectionConfig = @import("../redis/connection_config.zig").ConnectionConfig;

/// how often a server vouches for its people, and so how soon everyone hears of a change
pub const vouch_every_ms = 1_000;
const gone_after_ms = 5 * vouch_every_ms;
/// people named to a room; past this it only learns how many there are
const max_named = 50;
/// how long a jam's look outlasts its last person: as long as the store keeps a quiet jam
const look_kept_ms = std.time.ms_per_day;

/// How the jam's page draws its people. The host picks; faces unless they do.
pub const Look = enum { faces, marbles };

pub const Room = struct {
    people: []const []const u8,
    count: usize,
    look: Look = .faces,

    pub fn eql(self: Room, other: Room) bool {
        if (self.look != other.look or self.count != other.count or self.people.len != other.people.len) return false;
        for (self.people, other.people) |mine, theirs| if (!std.mem.eql(u8, mine, theirs)) return false;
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
        const head = [_][]const u8{ "EVAL", vouch_script, "3", live, came, try lookKey(arena, room), std.fmt.comptimePrint("{d}", .{gone_after_ms}), std.fmt.comptimePrint("{d}", .{max_named - 1}), std.fmt.comptimePrint("{d}", .{look_kept_ms}) };
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const reply = try self.ask(try std.mem.concat(arena, []const u8, &.{ &head, here }));
        if (reply != .array or reply.array.len != 3 or reply.array[0] != .integer or reply.array[1] != .array) return error.InvalidRedisReply;
        const people = try arena.alloc([]const u8, reply.array[1].array.len);
        for (people, reply.array[1].array) |*person, value| person.* = try arena.dupe(u8, switch (value) {
            .bulk => |bytes| bytes orelse return error.InvalidRedisReply,
            .string => |bytes| bytes,
            else => return error.InvalidRedisReply,
        });
        const look: ?[]const u8 = switch (reply.array[2]) {
            .nil => null,
            .bulk => |bytes| bytes,
            .string => |bytes| bytes,
            else => return error.InvalidRedisReply,
        };
        return .{
            .people = people,
            .count = std.math.cast(usize, reply.array[0].integer) orelse return error.InvalidRedisReply,
            .look = std.meta.stringToEnum(Look, look orelse "") orelse .faces,
        };
    }

    /// The host's pick, for everyone in the room to hear at the next vouch.
    pub fn pick(self: *People, arena: std.mem.Allocator, room: []const u8, look: Look) !void {
        const key = try lookKey(arena, room);
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        _ = try self.ask(&.{ "SET", key, @tagName(look), "PX", std.fmt.comptimePrint("{d}", .{look_kept_ms}) });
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

// Two sorted sets of people: when each lapses, and when each came in. Redis's clock decides both.
// The third key is the host's pick, kept as long as anyone comes back within a day.
const vouch_script =
    \\local t = redis.call('TIME')
    \\local now = t[1] * 1000 + math.floor(t[2] / 1000)
    \\for i = 4, #ARGV do
    \\  redis.call('ZADD', KEYS[1], string.format('%d', now + ARGV[1]), ARGV[i])
    \\  redis.call('ZADD', KEYS[2], 'NX', string.format('%d', now), ARGV[i])
    \\end
    \\for _, gone in ipairs(redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', string.format('%d', now))) do
    \\  redis.call('ZREM', KEYS[1], gone)
    \\  redis.call('ZREM', KEYS[2], gone)
    \\end
    \\if #ARGV > 3 then
    \\  redis.call('PEXPIRE', KEYS[1], ARGV[1])
    \\  redis.call('PEXPIRE', KEYS[2], ARGV[1])
    \\  redis.call('PEXPIRE', KEYS[3], ARGV[3])
    \\end
    \\return {redis.call('ZCARD', KEYS[2]), redis.call('ZRANGE', KEYS[2], 0, ARGV[2]), redis.call('GET', KEYS[3])}
;

test "two servers name everyone in a jam in the order they came, and someone nobody vouches for is gone" {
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

    _ = try left.vouch(a, room, &.{"did:plc:zoe"});
    try std.Io.sleep(io, .fromMilliseconds(5), .awake);
    const both = try right.vouch(a, room, &.{"did:plc:abe"});
    try std.testing.expect(both.eql(.{ .people = &.{ "did:plc:zoe", "did:plc:abe" }, .count = 2 }));
    // the same person on a second server is one person, and keeps their place
    try std.testing.expect(both.eql(try left.vouch(a, room, &.{ "did:plc:abe", "did:plc:zoe" })));

    // someone at the door asks without coming in, and hears what the host picked on another server
    try std.testing.expect(both.eql(try right.vouch(a, room, &.{})));
    try left.pick(a, room, .marbles);
    try std.testing.expectEqual(Look.marbles, (try right.vouch(a, room, &.{})).look);
    try left.pick(a, room, .faces);

    // zoe's server stops vouching
    const live = try a.print("plyr:next:jam-people:{s}", .{room});
    _ = try right.client.?.sendCommand(&.{ "ZADD", live, "1", "did:plc:zoe" });
    try std.testing.expect((try right.vouch(a, room, &.{"did:plc:abe"})).eql(.{ .people = &.{"did:plc:abe"}, .count = 1 }));
}
