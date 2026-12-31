const std = @import("std");
pub const S = []const u8;
pub const J = std.json.Value;
pub const Row = []const S;
pub const Rows = []const Row;
pub const List = std.ArrayList;

// One lock-owning session, one job at a time. Job and record arenas are
// discarded after use, including on error. No reconnect behind the lock.
pub var a: std.mem.Allocator = undefined;
pub var io: std.Io = undefined;
pub var dry = false;
pub var deadline: i64 = 0;
var db: *anyopaque = undefined;
extern fn getenv([*:0]const u8) ?[*:0]const u8;
extern fn time(?*i64) i64;
pub extern fn sleep(c_uint) c_uint;
extern fn signal(c_int, *const fn (c_int) callconv(.c) void) ?*anyopaque;
var stopped: std.atomic.Value(bool) = .init(false);
fn stop(_: c_int) callconv(.c) void {
    stopped.store(true, .monotonic);
}

pub fn signals() void {
    _ = signal(15, stop);
    _ = signal(2, stop);
}

pub fn stopping() bool {
    return stopped.load(.monotonic);
}

pub fn now() i64 {
    return time(null);
}

pub fn check() !void {
    if (stopping()) return error.Stopping;
    if (now() >= deadline) return error.Timeout;
}

pub fn env(name: [:0]const u8, default: S) S {
    return if (getenv(name.ptr)) |v| std.mem.span(v) else default;
}

pub fn need(name: [:0]const u8) !S {
    const v = env(name, "");
    if (v.len == 0) {
        std.debug.print("missing {s}\n", .{name});
        return error.MissingSetting;
    }
    return v;
}

pub fn fmt(comptime f: S, args: anytype) S {
    return a.print(f, args) catch @panic("allocation failed");
}

pub fn num(n: anytype) S {
    return fmt("{d}", .{n});
}

pub fn int(v: S) i64 {
    return std.fmt.parseInt(i64, v, 10) catch 0;
}

pub fn eq(x: S, y: S) bool {
    return std.mem.eql(u8, x, y);
}

pub fn has(x: S, y: S) bool {
    return std.mem.find(u8, x, y) != null;
}

pub fn starts(x: S, y: S) bool {
    return std.mem.startsWith(u8, x, y);
}

pub fn trim(v: S) S {
    return std.mem.trim(u8, v, " \r\t\n");
}

pub fn fallback(v: S, d: S) S {
    return if (v.len == 0) d else v;
}

pub fn cut(v: S, n: usize) S {
    var count: usize = 0;
    for (v, 0..) |c, i| {
        if (c & 0xc0 != 0x80) {
            if (count == n) return v[0..i];
            count += 1;
        }
    }
    return v;
}

pub fn len(v: S) usize {
    return std.unicode.utf8CountCodepoints(v) catch v.len;
}

pub fn join(sep: S, parts: []const S) S {
    return std.mem.join(a, sep, parts) catch @panic("allocation failed");
}

pub fn replace(v: S, before: S, after: S) S {
    return std.mem.replaceOwned(u8, a, v, before, after) catch @panic("allocation failed");
}

pub fn z(v: S) [:0]const u8 {
    return a.dupeSentinel(u8, v, 0) catch @panic("allocation failed");
}

pub fn encode(v: S) S {
    const b = a.alloc(u8, v.len * 3) catch @panic("allocation failed");
    var i: usize = 0;
    for (v) |c| {
        if (std.ascii.isAlphanumeric(c) or std.mem.findScalar(u8, "-_.~", c) != null) {
            b[i] = c;
            i += 1;
        } else {
            const hex = "0123456789ABCDEF";
            b[i..][0..3].* = .{ '%', hex[c >> 4], hex[c & 15] };
            i += 3;
        }
    }
    return b[0..i];
}

pub fn parse(v: S) !J {
    return std.json.parseFromSliceLeaky(J, a, v, .{ .duplicate_field_behavior = .use_last });
}

pub fn json(value: anytype) S {
    return std.json.Stringify.valueAlloc(a, value, .{}) catch @panic("json encoding");
}

pub fn get(v: J, k: S) J {
    return if (v == .object) v.object.get(k) orelse .null else .null;
}

pub fn str(v: J, k: S) S {
    const x = get(v, k);
    return if (x == .string) x.string else "";
}

pub fn required(v: J, k: S) !S {
    const x = str(v, k);
    if (x.len == 0) return error.InvalidResponse;
    return x;
}

pub fn items(v: J) []const J {
    return if (v == .array) v.array.items else &.{};
}

pub fn array(v: J, k: S) ![]const J {
    const x = get(v, k);
    if (x != .array) return error.InvalidResponse;
    return items(x);
}

pub fn yes(v: J, k: S) bool {
    const x = get(v, k);
    return x == .bool and x.bool;
}

pub fn base64(data: S, url: bool) S {
    const enc = if (url) std.base64.url_safe_no_pad.Encoder else std.base64.standard.Encoder;
    return enc.encode(a.alloc(u8, enc.calcSize(data.len)) catch @panic("allocation failed"), data);
}
extern fn PQconnectdbParams([*]const ?[*:0]const u8, [*]const ?[*:0]const u8, c_int) ?*anyopaque;
extern fn PQstatus(*anyopaque) c_int;
extern fn PQfinish(*anyopaque) void;
extern fn PQexecParams(*anyopaque, [*:0]const u8, c_int, ?*anyopaque, [*]?[*:0]const u8, ?*anyopaque, ?*anyopaque, c_int) ?*anyopaque;
extern fn PQresultStatus(*anyopaque) c_int;
extern fn PQresultErrorField(*anyopaque, c_int) ?[*:0]const u8;
extern fn PQntuples(*anyopaque) c_int;
extern fn PQnfields(*anyopaque) c_int;
extern fn PQgetvalue(*anyopaque, c_int, c_int) [*:0]const u8;
extern fn PQclear(*anyopaque) void;
pub fn open() !void {
    const url = try need("DATABASE_URL");
    if (has(url, "-pooler.")) return error.DirectConnectionRequired;
    const dsn = replace(replace(replace(url, "postgresql+psycopg://", "postgresql://"), "postgresql+psycopg2://", "postgresql://"), "postgresql+asyncpg://", "postgresql://");
    db = PQconnectdbParams(&.{
        "dbname",
        "application_name",
        "connect_timeout",
        "keepalives_idle",
        "keepalives_interval",
        "keepalives_count",
        null,
    }, &.{ z(dsn).ptr, "plyr-moderation-worker", "10", "10", "5", "3", null }, 1) orelse return error.Connect;
    errdefer close();
    if (PQstatus(db) != 0) return error.Connect;
    try exec("set statement_timeout='60s'", &.{});
}

pub fn close() void {
    PQfinish(db);
}

pub fn query(sql: S, args: []const ?S) !Rows {
    var params: [16]?[*:0]const u8 = undefined;
    for (args, 0..) |arg, i| {
        params[i] = if (arg) |v| blk: {
            if (std.mem.findScalar(u8, v, 0) != null) return error.InvalidText;
            break :blk z(v).ptr;
        } else null;
    }
    const result = PQexecParams(db, z(sql).ptr, @intCast(args.len), null, &params, null, null, 0) orelse return error.ConnectionLost;
    defer PQclear(result);
    switch (PQresultStatus(result)) {
        1, 2 => {},
        else => {
            if (PQstatus(db) != 0) return error.ConnectionLost;
            std.debug.print("postgres {s} in {s}\n", .{
                if (PQresultErrorField(result, 'C')) |v| std.mem.span(v) else "?",
                cut(sql, 60),
            });
            return error.Database;
        },
    }
    const rows = try a.alloc(Row, @intCast(PQntuples(result)));
    for (rows, 0..) |*row, i| {
        const cells = try a.alloc(S, @intCast(PQnfields(result)));
        for (cells, 0..) |*cell, j| cell.* = try a.dupe(u8, std.mem.span(PQgetvalue(result, @intCast(i), @intCast(j))));
        row.* = cells;
    }
    return rows;
}

pub fn one(sql: S, args: []const ?S) !S {
    const rows = try query(sql, args);
    return if (rows.len == 0) "" else rows[0][0];
}

pub fn exec(sql: S, args: []const ?S) !void {
    _ = try query(sql, args);
}

pub fn begin() !void {
    try exec(if (dry) "savepoint step" else "begin", &.{});
}

pub fn commit() !void {
    try exec(if (dry) "release step" else "commit", &.{});
}

pub fn rollback() void {
    exec(if (dry) "rollback to step" else "rollback", &.{}) catch {};
}

pub fn sqlFile(comptime name: S) S {
    return @embedFile("sql/" ++ name ++ ".sql");
}

pub fn micros() !S {
    return one("select (extract(epoch from clock_timestamp())*1000000)::bigint", &.{});
}

pub fn run(argv: []const S) !S {
    var empty = std.process.Environ.Map.init(a);
    const r = try std.process.run(a, io, .{
        .argv = argv,
        .environ_map = &empty,
        .stdout_limit = .limited(12000000),
        .stderr_limit = .limited(65536),
        .timeout = .{ .duration = .{ .raw = .fromSeconds(60), .clock = .awake } },
    });
    if (r.term != .exited or r.term.exited != 0) return error.Media;
    return r.stdout;
}
