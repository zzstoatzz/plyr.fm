//! How many players are tuned in right now. A player says so every 20 seconds
//! while it plays and lapses `gone_after_s` after its last word, so nothing has
//! to say goodbye. Kept in Redis, so every server hears a beat and gives the
//! same count. Radio itself never reads this: without Redis only the count is gone.

const std = @import("std");
const redis = @import("redis");
const ConnectionConfig = @import("../redis/connection_config.zig").ConnectionConfig;
const Station = @import("station.zig").Station;

/// two missed beats and a little slack
const gone_after_s = 45;
/// past this a station counts nobody new, which bounds what beats can store
const capacity = 10_000;

pub const Listeners = struct {
    allocator: std.mem.Allocator,
    io: std.Io,
    config: ConnectionConfig,
    client: ?redis.Client = null,
    mutex: std.Io.Mutex = .init,

    pub fn init(allocator: std.mem.Allocator, io: std.Io, url: []const u8) !Listeners {
        return .{ .allocator = allocator, .io = io, .config = try ConnectionConfig.parse(allocator, url) };
    }

    pub fn deinit(self: *Listeners) void {
        if (self.client) |*client| client.close();
        self.config.deinit();
    }

    /// Counts `session` at `station`, moving it there from any other.
    pub fn beat(self: *Listeners, arena: std.mem.Allocator, session: []const u8, station: *const Station) !i64 {
        const at = try arena.print("{s}at:{s}", .{ prefix, session });
        return self.command(&.{ "EVAL", beat_script, "2", try key(arena, station), at, session, lifetime_ms, capacity_text });
    }

    pub fn count(self: *Listeners, arena: std.mem.Allocator, station: *const Station) !i64 {
        return self.command(&.{ "EVAL", count_script, "1", try key(arena, station) });
    }

    fn command(self: *Listeners, args: []const []const u8) !i64 {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        if (self.client == null) self.client = try self.config.connect(self.io, self.allocator);
        const reply = self.client.?.sendCommand(args) catch |err| {
            self.client.?.close();
            self.client = null;
            return err;
        };
        return switch (reply) {
            .integer => |value| value,
            else => error.InvalidRedisReply,
        };
    }
};

const prefix = "plyr:next:radio:";
const lifetime_ms = std.fmt.comptimePrint("{d}", .{gone_after_s * std.time.ms_per_s});
const capacity_text = std.fmt.comptimePrint("{d}", .{capacity});

fn key(arena: std.mem.Allocator, station: *const Station) ![]const u8 {
    return arena.print("{s}{s}:listeners", .{ prefix, station.slug });
}

// A station is a sorted set of sessions, scored by when each lapses. Redis's
// clock decides, so servers needn't agree on the time.
const now_script =
    \\local t = redis.call('TIME')
    \\local now = t[1] * 1000 + math.floor(t[2] / 1000)
    \\redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', string.format('%d', now))
    \\local count = redis.call('ZCARD', KEYS[1])
    \\
;

const count_script = now_script ++ "return count";

const beat_script = now_script ++
    \\local session, lifetime, capacity = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3])
    \\local was = redis.call('GET', KEYS[2])
    \\if was and was ~= KEYS[1] then redis.call('ZREM', was, session) end
    \\if count >= capacity and not redis.call('ZSCORE', KEYS[1], session) then return count end
    \\redis.call('ZADD', KEYS[1], string.format('%d', now + lifetime), session)
    \\redis.call('PEXPIRE', KEYS[1], lifetime)
    \\redis.call('SET', KEYS[2], KEYS[1], 'PX', lifetime)
    \\return redis.call('ZCARD', KEYS[1])
;
