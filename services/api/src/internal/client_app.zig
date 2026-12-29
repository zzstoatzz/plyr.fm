//! Which app a request came from, in few enough names to chart: ours, someone
//! else's site or program, a crawler, or a development build. The name comes
//! from the user agent and origin and says nothing about who sent it.

const std = @import("std");

pub const App = struct {
    name: []const u8,
    /// which build of the iPhone app
    build: ?[]const u8 = null,
};

pub const max_name = 40;

/// What the stats page charts plays by: plyr.fm's own apps, and everything else.
pub const Player = enum { iphone, @"web-phone", @"web-computer", other };

/// Who a play counts for, or null for one no listener made: a crawler, a
/// development build, or the check that runs after each deploy.
pub fn player(user_agent: ?[]const u8, origin: ?[]const u8) ?Player {
    var buffer: [max_name]u8 = undefined;
    const name = identify(&buffer, user_agent, origin).name;
    for ([_][]const u8{ "crawler", "development", "plyr-zig-canary-smoke" }) |ours| if (std.mem.eql(u8, name, ours)) return null;
    return std.meta.stringToEnum(Player, name) orelse .other;
}

const crawlers = [_][]const u8{ "bot", "crawler", "spider", "headless", "lightpanda", "externalagent", "webindexer" };

pub fn isCrawler(user_agent: []const u8) bool {
    for (crawlers) |word| if (std.ascii.findIgnoreCase(user_agent, word) != null) return true;
    return false;
}

/// A result borrows from the headers or from `buffer`.
pub fn identify(buffer: *[max_name]u8, user_agent: ?[]const u8, origin: ?[]const u8) App {
    const agent = user_agent orelse "";
    // the iPhone app's user agent is iOS's own, `plyrfm/<build> CFNetwork/…`. Xcode builds are all build 1
    if (std.mem.cutPrefix(u8, agent, "plyrfm/")) |rest| {
        const digits = rest[0 .. std.mem.findNone(u8, rest, "0123456789") orelse rest.len];
        if (std.mem.eql(u8, digits, "1")) return .{ .name = "development" };
        return .{ .name = "iphone", .build = if (digits.len > 0 and digits.len <= 8) digits else null };
    }
    if (isCrawler(agent)) return .{ .name = "crawler" };
    if (origin) |value| if (site(value)) |host| {
        if (std.mem.eql(u8, host, "localhost") or std.mem.eql(u8, host, "127.0.0.1")) return .{ .name = "development" };
        if (!std.mem.eql(u8, host, "plyr.fm") and !std.mem.endsWith(u8, host, ".plyr.fm")) return .{ .name = lower(buffer, host) orelse "other" };
        // plyr.fm calls the API from people's browsers; a program can claim the origin too
        if (std.mem.startsWith(u8, agent, "Mozilla/")) return .{ .name = if (handheld(agent)) "web-phone" else "web-computer" };
    };
    // a browser that names no site is a person or a program reading the API directly
    if (agent.len == 0 or std.mem.startsWith(u8, agent, "Mozilla/")) return .{ .name = "other" };
    // everything else names itself first: `curl/8.5.0`, `plyrfm-python/0.2.0`
    return .{ .name = lower(buffer, agent[0 .. std.mem.findAny(u8, agent, "/ ") orelse agent.len]) orelse "other" };
}

fn site(origin: []const u8) ?[]const u8 {
    const host = std.mem.cutPrefix(u8, origin, "https://") orelse std.mem.cutPrefix(u8, origin, "http://") orelse return null;
    return host[0 .. std.mem.findScalar(u8, host, ':') orelse host.len];
}

fn handheld(agent: []const u8) bool {
    for ([_][]const u8{ "iPhone", "iPad", "Android", "Mobile" }) |word| if (std.mem.find(u8, agent, word) != null) return true;
    return false;
}

/// The name in lowercase, or null for one no app or site would have: both
/// headers are whatever the sender typed.
fn lower(buffer: *[max_name]u8, name: []const u8) ?[]const u8 {
    if (name.len == 0 or name.len > buffer.len) return null;
    for (name) |c| if (!std.ascii.isAlphanumeric(c) and c != '.' and c != '-' and c != '_') return null;
    return std.ascii.lowerString(buffer, name);
}

test "requests are named by app, from user agents and origins seen in production" {
    const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
    const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3.1 Mobile/15E148 Safari/604.1";
    const cases = [_]struct { ?[]const u8, ?[]const u8, []const u8, ?[]const u8 }{
        .{ "plyrfm/69 CFNetwork/3896.400.1 Darwin/27.4.0", null, "iphone", "69" },
        .{ "plyrfm/1 CFNetwork/3860.600.12 Darwin/25.5.0", null, "development", null },
        .{ "plyrfm/", null, "iphone", null },
        .{ chrome, "https://plyr.fm", "web-computer", null },
        .{ safari, "https://plyr.fm", "web-phone", null },
        .{ chrome, "http://127.0.0.1:5174", "development", null },
        .{ chrome, "https://www.atmotorcity.social", "www.atmotorcity.social", null },
        .{ chrome, "https://notplyr.fm", "notplyr.fm", null },
        .{ chrome, null, "other", null },
        .{ "Lightpanda/1.0", "https://plyr.fm", "crawler", null },
        .{ "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36", "https://plyr.fm", "crawler", null },
        .{ "Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)", "https://plyr.fm", "crawler", null },
        .{ "node", "https://plyr.fm", "node", null },
        .{ "curl/8.5.0", null, "curl", null },
        .{ "plyrfm-python/0.2.0", null, "plyrfm-python", null },
        .{ "Inkmosphere/3.1 (Mudita Kompakt; e-ink atproto client)", null, "inkmosphere", null },
        .{ "github.com/mrd0ll4r/bluesky_downloader/labeler_logger", null, "github.com", null },
        .{ null, null, "other", null },
        .{ "", "null", "other", null },
        .{ "<script>/1", null, "other", null },
        .{ &@as([41]u8, @splat('a')), null, "other", null },
    };
    for (cases) |case| {
        var buffer: [max_name]u8 = undefined;
        const app = identify(&buffer, case[0], case[1]);
        try std.testing.expectEqualStrings(case[2], app.name);
        try std.testing.expectEqualDeep(case[3], app.build);
    }
}

test "plays are charted under four names, and only a listener's" {
    const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
    try std.testing.expectEqual(Player.iphone, player("plyrfm/69 CFNetwork/3896.400.1 Darwin/27.4.0", null).?);
    try std.testing.expectEqual(Player.@"web-computer", player(chrome, "https://plyr.fm").?);
    try std.testing.expectEqual(Player.other, player(chrome, "https://chadtmiller-com.knotless.page").?);
    try std.testing.expectEqual(Player.other, player(null, null).?);
    try std.testing.expectEqual(null, player("Lightpanda/1.0", "https://plyr.fm"));
    try std.testing.expectEqual(null, player("plyrfm/1 CFNetwork/3860.600.12 Darwin/25.5.0", null));
    try std.testing.expectEqual(null, player("plyr-zig-canary-smoke/1", null));
}
