const std = @import("std");
const r = @import("runtime.zig");
const S = r.S;
const eq = r.eq;
const fmt = r.fmt;

extern fn g_utf8_strdown([*]const u8, isize) [*:0]u8;
extern fn g_unichar_isalnum(u32) c_int;
extern fn g_free(*anyopaque) void;
pub fn slug(v: S) S {
    const lower = g_utf8_strdown(v.ptr, @intCast(v.len));
    defer g_free(@ptrCast(lower));
    const bytes = std.mem.span(lower);
    const out = r.a.alloc(u8, bytes.len) catch @panic("allocation failed");
    var i: usize = 0;
    const view = std.unicode.Utf8View.init(bytes) catch return "";
    var it = view.iterator();
    while (it.nextCodepointSlice()) |part| {
        if (g_unichar_isalnum(std.unicode.utf8Decode(part) catch continue) == 0) continue;
        @memcpy(out[i..][0..part.len], part);
        i += part.len;
    }
    return out[0..i];
}

pub fn own(artist: S, names: []const S) bool {
    const m = slug(artist);
    if (r.len(m) < 4) return false;
    for (names) |name| {
        const n = slug(name);
        if (r.len(n) >= 4 and (r.has(m, n) or r.has(n, m))) return true;
    }
    return false;
}

pub fn seconds(s: S) ?i64 {
    var parts = std.mem.splitScalar(u8, s, ':');
    var total: i64 = 0;
    var n: usize = 0;
    while (parts.next()) |p| {
        if (n >= 3) return null;
        total = total * 60 + (std.fmt.parseInt(u32, p, 10) catch return null);
        n += 1;
    }
    return if (n >= 2) total else null;
}

pub fn clock(s: i64) S {
    return fmt("{d}:{d:0>2}", .{ @divTrunc(s, 60), @as(u64, @intCast(@mod(s, 60))) });
}

pub const Heard = struct {
    artist: S,
    title: S,
    start: i64,
    end: i64,
    pub fn duration(h: Heard) i64 {
        return @max(0, h.end - h.start);
    }
    pub fn parse(line: S) ?Heard {
        if (!std.mem.endsWith(u8, line, ")")) return null;
        const sep = std.mem.find(u8, line, " - ") orelse return null;
        const pos = std.mem.findLast(u8, line, " (") orelse return null;
        if (sep == 0 or pos <= sep + 3) return null;
        var pair = std.mem.splitScalar(u8, line[pos + 2 .. line.len - 1], '-');
        return .{
            .artist = line[0..sep],
            .title = line[sep + 3 .. pos],
            .start = seconds(pair.next() orelse return null) orelse return null,
            .end = seconds(pair.next() orelse return null) orelse return null,
        };
    }
};

const Point = struct {
    offset: i64,
    lag: i64,
    fn less(_: void, x: Point, y: Point) bool {
        return x.lag < y.lag;
    }
};

const Span = struct {
    count: usize = 0,
    start: i64 = std.math.maxInt(i64),
    end: i64 = 0,
    fn add(self: *Span, t: i64) void {
        self.start = @min(self.start, t);
        self.end = @max(self.end, t + 12);
        self.count += 1;
    }
};

const Song = struct {
    artist: S,
    title: S,
    points: std.ArrayList(Point) = .empty,
    all: Span = .{},
    best: Span = .{},
    fn rank(_: void, x: Song, y: Song) bool {
        return if (x.best.count == y.best.count) x.all.count > y.all.count else x.best.count > y.best.count;
    }
    fn measure(self: *Song) !void {
        const pts = self.points.items;
        std.mem.sort(Point, pts, {}, Point.less);
        var offsets: std.AutoHashMapUnmanaged(i64, void) = .empty;
        for (pts) |p| {
            if (!(try offsets.getOrPut(r.a, p.offset)).found_existing) self.all.add(p.offset);
        }
        for (pts, 0..) |p, i| {
            offsets.clearRetainingCapacity();
            var span = Span{};
            for (pts[i..]) |q| {
                if (q.lag > p.lag + 8) break;
                if (!(try offsets.getOrPut(r.a, q.offset)).found_existing) span.add(q.offset);
            }
            if (span.count > self.best.count) self.best = span;
        }
    }
};

pub fn evidence(response: r.J, stride: i64, names: []const S) ![]const S {
    if (!eq(r.str(response, "status"), "success")) return error.Audd;
    const result = r.get(response, "result");
    if (result == .null or result == .object) return &.{};
    if (result != .array) return error.Audd;
    var songs: std.ArrayList(Song) = .empty;
    var scanned: std.AutoHashMapUnmanaged(i64, void) = .empty;
    for (r.items(result)) |group| {
        const off = r.get(group, "offset");
        const t = switch (off) {
            .integer => @divFloor(off.integer, 1000),
            .string => seconds(off.string) orelse continue,
            else => continue,
        };
        if (t < 0 or t > 86400) continue;
        for (r.items(r.get(group, "songs"))) |match| {
            const code = seconds(r.str(match, "timecode")) orelse continue;
            const artist = r.trim(r.fallback(r.str(match, "artist"), "Unknown"));
            const title = r.trim(r.fallback(r.str(match, "title"), "Unknown"));
            try scanned.put(r.a, t, {});
            const song = for (songs.items) |*s| {
                if (std.ascii.eqlIgnoreCase(s.artist, artist) and std.ascii.eqlIgnoreCase(s.title, title)) break s;
            } else blk: {
                try songs.append(r.a, .{ .artist = artist, .title = title });
                break :blk &songs.items[songs.items.len - 1];
            };
            try song.points.append(r.a, .{ .offset = t, .lag = t - code });
        }
    }
    for (songs.items) |*s| try s.measure();
    std.mem.sort(Song, songs.items, {}, Song.rank);
    var lines: std.ArrayList(S) = .empty;
    for (songs.items) |s| {
        const span = if (s.best.count >= @as(usize, if (stride > 1) 3 else 4)) s.best else if (s.all.count >= @as(usize, if (stride > 1) 3 else 6) and s.all.count * 5 >= scanned.count() * 4) s.all else continue;
        if (own(s.artist, names)) continue;
        try lines.append(r.a, fmt("{s} - {s} ({s}-{s})", .{ s.artist, s.title, clock(span.start), clock(span.end) }));
        if (lines.items.len == 3) break;
    }
    return lines.items;
}
