//! Subsonic request parameters. The spec allows them in the query string or
//! a POSTed form body (libsonic and others POST by default), so both merge
//! into one list, query first. Parsing is lenient: clients send empty values
//! and stray separators, and a malformed pair is skipped rather than failing
//! the request. std-only, like `protocol.zig`.

const std = @import("std");

pub const max_pairs = 256;

pub const Pair = struct {
    name: []const u8,
    value: []const u8,
};

pub const Params = struct {
    pairs: []const Pair,

    pub fn get(self: Params, name: []const u8) ?[]const u8 {
        for (self.pairs) |pair| if (std.mem.eql(u8, pair.name, name)) return pair.value;
        return null;
    }

    /// a present, non-empty value
    pub fn text(self: Params, name: []const u8) ?[]const u8 {
        const value = self.get(name) orelse return null;
        return if (value.len == 0) null else value;
    }

    /// every value given for a repeatable parameter (`id` on scrobble)
    pub fn all(self: Params, allocator: std.mem.Allocator, name: []const u8) ![]const []const u8 {
        var values: std.ArrayList([]const u8) = .empty;
        for (self.pairs) |pair| if (std.mem.eql(u8, pair.name, name)) try values.append(allocator, pair.value);
        return values.toOwnedSlice(allocator);
    }

    /// a non-negative integer, `fallback` when absent or unreadable, at most `max`
    pub fn count(self: Params, name: []const u8, fallback: usize, max: usize) usize {
        const value = self.text(name) orelse return @min(fallback, max);
        const parsed = std.fmt.parseInt(usize, value, 10) catch return @min(fallback, max);
        return @min(parsed, max);
    }
};

/// `target` is the request's origin-form path and query; `form` is a POSTed
/// `application/x-www-form-urlencoded` body, or null.
pub fn parse(allocator: std.mem.Allocator, target: []const u8, form: ?[]const u8) !Params {
    var pairs: std.ArrayList(Pair) = .empty;
    if (std.mem.indexOfScalar(u8, target, '?')) |index| try collect(allocator, &pairs, target[index + 1 ..]);
    if (form) |body| try collect(allocator, &pairs, body);
    return .{ .pairs = try pairs.toOwnedSlice(allocator) };
}

fn collect(allocator: std.mem.Allocator, pairs: *std.ArrayList(Pair), encoded: []const u8) !void {
    var parts = std.mem.splitScalar(u8, encoded, '&');
    while (parts.next()) |part| {
        if (part.len == 0) continue;
        if (pairs.items.len >= max_pairs) return;
        const equals = std.mem.indexOfScalar(u8, part, '=');
        const raw_name = if (equals) |index| part[0..index] else part;
        if (raw_name.len == 0) continue;
        try pairs.append(allocator, .{
            .name = try decode(allocator, raw_name),
            .value = try decode(allocator, if (equals) |index| part[index + 1 ..] else ""),
        });
    }
}

/// form decoding: `+` is a space, `%XX` a byte; a broken escape stays literal
pub fn decode(allocator: std.mem.Allocator, encoded: []const u8) ![]const u8 {
    if (std.mem.indexOfAny(u8, encoded, "%+") == null) return encoded;
    var out = try allocator.alloc(u8, encoded.len);
    var read: usize = 0;
    var write: usize = 0;
    while (read < encoded.len) {
        const c = encoded[read];
        if (c == '+') {
            out[write] = ' ';
            read += 1;
        } else if (c == '%' and read + 2 < encoded.len and hex(encoded[read + 1]) != null and hex(encoded[read + 2]) != null) {
            out[write] = hex(encoded[read + 1]).? * 16 + hex(encoded[read + 2]).?;
            read += 3;
        } else {
            out[write] = c;
            read += 1;
        }
        write += 1;
    }
    return out[0..write];
}

fn hex(c: u8) ?u8 {
    return std.fmt.charToDigit(c, 16) catch null;
}

const testing = std.testing;

test "query and form merge, query first, leniently" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const params = try parse(a, "/rest/search3.view?u=nate&&query=two+words%21&f=json&bad%zz=1&=x&flag", "u=other&id=1&id=2");
    try testing.expectEqualStrings("nate", params.get("u").?);
    try testing.expectEqualStrings("two words!", params.get("query").?);
    try testing.expectEqualStrings("1", params.get("bad%zz").?);
    try testing.expectEqualStrings("", params.get("flag").?);
    try testing.expect(params.text("flag") == null);
    const ids = try params.all(a, "id");
    try testing.expectEqual(@as(usize, 2), ids.len);
    try testing.expectEqualStrings("2", ids[1]);
}

test "counts fall back and clamp" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const params = try parse(arena.allocator(), "/rest/x?size=900&offset=-3&n=7", null);
    try testing.expectEqual(@as(usize, 500), params.count("size", 10, 500));
    try testing.expectEqual(@as(usize, 0), params.count("offset", 0, 10_000));
    try testing.expectEqual(@as(usize, 7), params.count("n", 1, 500));
    try testing.expectEqual(@as(usize, 10), params.count("missing", 10, 500));
}
