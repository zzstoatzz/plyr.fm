//! Who is tuned in right now. A player says so every `beat_s` while it plays
//! and lapses `gone_after_s` after its last word, so nothing has to say
//! goodbye. Kept in Redis, so every server hears a beat and gives the same
//! count. Radio itself never reads this: without Redis only the count is gone.

const std = @import("std");
const redis = @import("redis");
const ConnectionConfig = @import("../redis/connection_config.zig").ConnectionConfig;
const Station = @import("station.zig").Station;

/// what players are told to wait between beats
pub const beat_s = 20;
/// two missed beats and a little slack
pub const gone_after_s = 45;
/// past this a station counts nobody new, which bounds what beats can store
const capacity = 10_000;
/// faces sent with an answer; `count` still covers everyone
const listed = 24;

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

    /// Counts `session` at `station`, moving it there from any other. `did` is
    /// the account it just proved; null keeps the one proved earlier.
    pub fn beat(self: *Listeners, arena: std.mem.Allocator, session: []const u8, station: *const Station, did: ?[]const u8) !Answer {
        const key = try arena.print("{s}session:{s}", .{ prefix, session });
        return self.ask(arena, &.{ "EVAL", beat_script, "1", key, prefix, station.slug, session, did orelse "", lifetime_ms, capacity_text });
    }

    pub fn answer(self: *Listeners, arena: std.mem.Allocator, station: *const Station) !Answer {
        return self.ask(arena, &.{ "EVAL", read_script, "0", prefix, station.slug });
    }

    /// Scripts answer "<count> <signed in> <did> <did> ...".
    fn ask(self: *Listeners, arena: std.mem.Allocator, args: []const []const u8) !Answer {
        var words = std.mem.tokenizeScalar(u8, try self.command(arena, args), ' ');
        const count = try std.fmt.parseInt(usize, words.next() orelse return error.InvalidRedisReply, 10);
        const signed_in = std.mem.eql(u8, words.next() orelse return error.InvalidRedisReply, "1");
        var faces: std.ArrayList(Face) = .empty;
        while (words.next()) |did| try faces.append(arena, .{ .did = did });
        return .{ .count = count, .listeners = faces.items, .signed_in = signed_in };
    }

    fn command(self: *Listeners, arena: std.mem.Allocator, args: []const []const u8) ![]const u8 {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        if (self.client == null) self.client = try self.config.connect(self.io, self.allocator);
        const reply = self.client.?.sendCommand(args) catch |err| {
            self.client.?.close();
            self.client = null;
            return err;
        };
        return switch (reply) {
            .bulk => |value| try arena.dupe(u8, value orelse return error.InvalidRedisReply),
            else => error.InvalidRedisReply,
        };
    }
};

const prefix = "plyr:next:radio:";
const lifetime_ms = std.fmt.comptimePrint("{d}", .{gone_after_s * std.time.ms_per_s});
const capacity_text = std.fmt.comptimePrint("{d}", .{capacity});

// A station is two sorted sets, scored by when each member lapses: `people` by
// did, `guests` by session. `players` holds one person's sessions there, so one
// device leaving doesn't drop another that still plays. Redis's clock decides,
// so servers needn't agree on the time.
const time_script =
    \\local t = redis.call('TIME')
    \\local now = t[1] * 1000 + math.floor(t[2] / 1000)
    \\local function set(at, did) return prefix .. at .. (did ~= '' and ':people' or ':guests') end
    \\local function answer(signed_in)
    \\  local alive = '(' .. string.format('%d', now)
    \\  local people, guests = set(station, 'did'), set(station, '')
    \\  local count = redis.call('ZCOUNT', people, alive, '+inf') + redis.call('ZCOUNT', guests, alive, '+inf')
    \\  local dids = redis.call('ZRANGEBYSCORE', people, alive, '+inf', 'LIMIT', 0, 
++ std.fmt.comptimePrint("{d}", .{listed}) ++
    \\)
    \\  table.sort(dids)
    \\  return count .. ' ' .. signed_in .. ' ' .. table.concat(dids, ' ')
    \\end
    \\
;

const read_script = "local prefix, station = ARGV[1], ARGV[2]\n" ++ time_script ++ "return answer(0)";

const beat_script = "local prefix, station, session, did = ARGV[1], ARGV[2], ARGV[3], ARGV[4]\n" ++ time_script ++
    \\local lifetime, capacity = tonumber(ARGV[5]), tonumber(ARGV[6])
    \\local was = redis.call('HMGET', KEYS[1], 'station', 'did')
    \\if did == '' then did = was[2] or '' end
    \\local function players(at) return prefix .. at .. ':players:' .. did end
    \\if was[1] and was[2] == '' and (was[1] ~= station or did ~= '') then
    \\  redis.call('ZREM', set(was[1], ''), session)
    \\elseif was[1] and was[1] ~= station then
    \\  redis.call('ZREM', players(was[1]), session)
    \\  local last = redis.call('ZRANGE', players(was[1]), -1, -1, 'WITHSCORES')
    \\  if last[2] and tonumber(last[2]) > now then redis.call('ZADD', set(was[1], did), last[2], did)
    \\  else redis.call('ZREM', set(was[1], did), did) end
    \\end
    \\local home, who = set(station, did), did ~= '' and did or session
    \\redis.call('ZREMRANGEBYSCORE', home, '-inf', string.format('%d', now))
    \\if redis.call('ZCARD', home) >= capacity and not redis.call('ZSCORE', home, who) then return answer(0) end
    \\redis.call('ZADD', home, string.format('%d', now + lifetime), who)
    \\redis.call('PEXPIRE', home, lifetime)
    \\if did ~= '' then
    \\  redis.call('ZREMRANGEBYSCORE', players(station), '-inf', string.format('%d', now))
    \\  redis.call('ZADD', players(station), string.format('%d', now + lifetime), session)
    \\  redis.call('PEXPIRE', players(station), lifetime)
    \\end
    \\redis.call('HSET', KEYS[1], 'station', station, 'did', did)
    \\redis.call('PEXPIRE', KEYS[1], lifetime)
    \\return answer(did ~= '' and 1 or 0)
;
