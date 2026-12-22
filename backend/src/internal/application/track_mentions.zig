//! Records in other apps that point at a track (a teal.fm play, a bluesky
//! post, a DJ set), counted per collection. The counts come from
//! constellation (https://constellation.microcosm.blue), a public backlink
//! index run on one small machine, so plyr asks it from here and never from
//! browsers: once per track per hour, at most two at a time, with a user
//! agent naming plyr.fm and how to reach it. Anything that goes wrong answers
//! an empty list.

const std = @import("std");
const zat = @import("zat");
const track_domain = @import("../domain/track.zig");
const TextCache = @import("../space/text_cache.zig").TextCache;

pub const constellation_url = "https://constellation.microcosm.blue";
pub const user_agent = "plyr.fm (+https://plyr.fm; @plyr.fm)";
pub const ttl_seconds: i64 = 60 * 60;
/// a failed or skipped read is not asked again for this long
pub const retry_seconds: i64 = 10 * 60;
const max_in_flight = 2;
const max_response_bytes = 256 * 1024;
const deadline_ns = 4 * std.time.ns_per_s;
/// track pages share links in these forms; the numeric one is from before
/// the move to record ids
const page_origin = "https://plyr.fm/track/";

pub const Mentions = struct {
    cache: TextCache,
    in_flight: std.atomic.Value(u32) = .init(0),

    pub fn init(allocator: std.mem.Allocator, io: std.Io) Mentions {
        return .{ .cache = .init(allocator, io, 4096) };
    }

    pub fn deinit(self: *Mentions) void {
        self.cache.deinit();
    }
};

pub const Mention = struct { collection: []const u8, count: u64 };

/// The kept JSON array of mentions for `track`, read from constellation
/// when nothing is kept. Never fails for constellation's sake: a failed or
/// skipped read keeps and answers `[]` for `retry_seconds`.
pub fn forTrack(self: *Mentions, allocator: std.mem.Allocator, io: std.Io, collection: []const u8, track: track_domain.Track) ![]const u8 {
    const now = std.Io.Clock.real.now(io).toSeconds();
    if (try self.cache.get(allocator, track.record.uri, now)) |kept| return kept;
    var body: []const u8 = "[]";
    var keep_for = retry_seconds;
    if (self.in_flight.fetchAdd(1, .acq_rel) < max_in_flight) {
        defer _ = self.in_flight.fetchSub(1, .acq_rel);
        var targets: [3][]const u8 = undefined;
        var count: usize = 0;
        targets[count] = track.record.uri;
        count += 1;
        targets[count] = try std.fmt.allocPrint(allocator, "{s}{s}", .{ page_origin, track.id });
        count += 1;
        if (track.legacy_id) |legacy| {
            targets[count] = try std.fmt.allocPrint(allocator, "{s}{d}", .{ page_origin, legacy });
            count += 1;
        }
        if (read(allocator, io, collection, targets[0..count])) |found| {
            body = found;
            keep_for = ttl_seconds;
        } else |err| switch (err) {
            error.OutOfMemory => return err,
            else => std.log.warn("constellation read failed for {s}: {s}", .{ track.record.uri, @errorName(err) }),
        }
    } else _ = self.in_flight.fetchSub(1, .acq_rel);
    self.cache.put(track.record.uri, body, now + keep_for, now);
    return body;
}

/// The counts for every target, summed per collection, as a JSON array.
fn read(allocator: std.mem.Allocator, io: std.Io, track_collection: []const u8, targets: []const []const u8) ![]const u8 {
    // a fresh client per read: std.http keeps the clock and roots of its
    // first dial for its whole life (see net/pinned_tls.zig)
    var transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent);
    defer transport.deinit();
    var totals: std.StringArrayHashMapUnmanaged(u64) = .empty;
    for (targets) |target| {
        const url = try std.fmt.allocPrint(allocator, "{s}/links/all?target={f}", .{ constellation_url, std.fmt.alt(std.Uri.Component{ .raw = target }, .formatQuery) });
        var result = try transport.fetch(.{
            .url = url,
            .accept = "application/json",
            .max_response_size = max_response_bytes,
            .on_redirect = .refuse,
            .deadline_ns = deadline_ns,
        });
        defer result.deinit(transport.allocator);
        if (result.status != .ok) return error.ConstellationRefused;
        try add(allocator, &totals, track_collection, result.body);
    }
    return encode(allocator, &totals);
}

/// Adds one `/links/all` answer to `totals`, skipping plyr's own records.
pub fn add(allocator: std.mem.Allocator, totals: *std.StringArrayHashMapUnmanaged(u64), track_collection: []const u8, body: []const u8) !void {
    const own = ownNamespace(track_collection);
    const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
    if (parsed != .object) return error.ConstellationShape;
    const links = parsed.object.get("links") orelse return error.ConstellationShape;
    if (links != .object) return error.ConstellationShape;
    var collections = links.object.iterator();
    while (collections.next()) |entry| {
        const name = entry.key_ptr.*;
        if (std.mem.startsWith(u8, name, own) or !validNsid(name) or entry.value_ptr.* != .object) continue;
        var sum: u64 = 0;
        var paths = entry.value_ptr.object.iterator();
        while (paths.next()) |path| {
            if (path.value_ptr.* != .object) continue;
            const records = path.value_ptr.object.get("records") orelse continue;
            if (records == .integer and records.integer > 0) sum += @intCast(records.integer);
        }
        if (sum == 0) continue;
        const slot = try totals.getOrPut(allocator, name);
        if (!slot.found_existing) {
            slot.key_ptr.* = try allocator.dupe(u8, name);
            slot.value_ptr.* = 0;
        }
        slot.value_ptr.* += sum;
    }
}

pub fn encode(allocator: std.mem.Allocator, totals: *std.StringArrayHashMapUnmanaged(u64)) ![]const u8 {
    const list = try allocator.alloc(Mention, totals.count());
    for (totals.keys(), totals.values(), list) |name, count, *item| item.* = .{ .collection = name, .count = count };
    std.mem.sort(Mention, list, {}, struct {
        fn before(_: void, a: Mention, b: Mention) bool {
            return if (a.count != b.count) a.count > b.count else std.mem.lessThan(u8, a.collection, b.collection);
        }
    }.before);
    return std.json.Stringify.valueAlloc(allocator, list, .{});
}

/// `fm.plyr.` for `fm.plyr.track`
fn ownNamespace(track_collection: []const u8) []const u8 {
    const last = std.mem.lastIndexOfScalar(u8, track_collection, '.') orelse return track_collection;
    return track_collection[0 .. last + 1];
}

/// at least three dot-separated parts of letters, digits and hyphens
fn validNsid(name: []const u8) bool {
    if (name.len == 0 or name.len > 317) return false;
    var parts: usize = 0;
    var segments = std.mem.splitScalar(u8, name, '.');
    while (segments.next()) |segment| {
        if (segment.len == 0) return false;
        for (segment) |c| if (!std.ascii.isAlphanumeric(c) and c != '-') return false;
        parts += 1;
    }
    return parts >= 3;
}

test "counts other apps' records per collection across targets, skipping plyr's own" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var totals: std.StringArrayHashMapUnmanaged(u64) = .empty;
    try add(a, &totals, "fm.plyr.track",
        \\{"links":{"fm.plyr.like":{".subject.uri":{"records":30,"distinct_dids":30}},
        \\"app.bsky.feed.post":{".embed.external.uri":{"records":1,"distinct_dids":1},".embed.media.external.uri":{"records":1,"distinct_dids":1}},
        \\"fm.teal.feed.play":{".originUrl":{"records":8,"distinct_dids":2}},
        \\"fm.teal.actor.status":{".item.originUri":{"records":0,"distinct_dids":0}},
        \\"<script>":{".x":{"records":5}}}}
    );
    try add(a, &totals, "fm.plyr.track",
        \\{"links":{"fm.teal.feed.play":{".originUri":{"records":9,"distinct_dids":4}}}}
    );
    try std.testing.expectEqualStrings(
        \\[{"collection":"fm.teal.feed.play","count":17},{"collection":"app.bsky.feed.post","count":2}]
    , try encode(a, &totals));
}

test "a reply that isn't constellation's shape is refused" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var totals: std.StringArrayHashMapUnmanaged(u64) = .empty;
    try std.testing.expectError(error.ConstellationShape, add(a, &totals, "fm.plyr.track", "[]"));
    try std.testing.expectError(error.ConstellationShape, add(a, &totals, "fm.plyr.track", "{\"links\":[]}"));
    try std.testing.expectEqualStrings("[]", try encode(a, &totals));
}

test "the namespace is the track collection's" {
    try std.testing.expectEqualStrings("fm.plyr.", ownNamespace("fm.plyr.track"));
    try std.testing.expectEqualStrings("fm.plyr.dev.", ownNamespace("fm.plyr.dev.track"));
}
