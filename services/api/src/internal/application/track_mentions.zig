//! Records in other apps that point at a track (a teal.fm play, a bluesky
//! post, a DJ set), counted per collection. The counts come from
//! constellation (https://constellation.microcosm.blue), a public backlink
//! index run on one small machine, so plyr asks it from here and never from
//! browsers: once per track per hour, at most two at a time, with a user
//! agent naming plyr.fm and how to reach it. The counts answer an empty list
//! when anything goes wrong. The records behind one count are read only when
//! someone opens them, or when the count is too small to trust or to need a
//! list (see `refine`).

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
const page_size = 100;
/// the newest records kept per collection; the count still says how many exist
const max_pages = 10;
/// record reads one summary may add to its `/links/all` reads
const max_refine_reads = 8;
const deadline_ns = 4 * std.time.ns_per_s;
/// track pages share links in these forms; the numeric one is from before
/// the move to record ids
const page_origin = "https://plyr.fm/track/";

pub const Mentions = struct {
    /// the counts answered per track
    summaries: TextCache,
    /// where each track's links are, by track
    sources: TextCache,
    /// record keys per track and collection
    records: TextCache,
    in_flight: std.atomic.Value(u32) = .init(0),

    pub fn init(allocator: std.mem.Allocator, io: std.Io) Mentions {
        return .{
            .summaries = .init(allocator, io, 4096),
            .sources = .init(allocator, io, 4096),
            .records = .init(allocator, io, 512),
        };
    }

    pub fn deinit(self: *Mentions) void {
        self.summaries.deinit();
        self.sources.deinit();
        self.records.deinit();
    }

    fn enter(self: *Mentions) bool {
        if (self.in_flight.fetchAdd(1, .acq_rel) < max_in_flight) return true;
        self.leave();
        return false;
    }

    fn leave(self: *Mentions) void {
        _ = self.in_flight.fetchSub(1, .acq_rel);
    }
};

/// `uri` names the record when there is exactly one
pub const Mention = struct { collection: []const u8, count: u64, uri: ?[]const u8 = null };

/// One place constellation found links: `path` in `collection`'s records,
/// naming `target`.
pub const Source = struct { collection: []const u8, path: []const u8, target: []const u8, records: u64 };

/// The kept JSON array of mentions for `track`, read from constellation
/// when nothing is kept. Never fails for constellation's sake: a failed or
/// skipped read keeps and answers `[]` for `retry_seconds`.
pub fn forTrack(self: *Mentions, allocator: std.mem.Allocator, io: std.Io, collection: []const u8, track: track_domain.Track) ![]const u8 {
    const now = std.Io.Clock.real.now(io).toSeconds();
    if (try self.summaries.get(allocator, track.record.uri, now)) |kept| return kept;
    var body: []const u8 = "[]";
    var keep_for = retry_seconds;
    if (self.enter()) {
        defer self.leave();
        if (summarize(self, allocator, io, collection, track, now)) |found| {
            body = found;
            keep_for = ttl_seconds;
        } else |err| switch (err) {
            error.OutOfMemory => return err,
            else => std.log.warn("constellation read failed for {s}: {s}", .{ track.record.uri, @errorName(err) }),
        }
    }
    self.summaries.put(track.record.uri, body, now + keep_for, now);
    return body;
}

fn summarize(self: *Mentions, allocator: std.mem.Allocator, io: std.Io, collection: []const u8, track: track_domain.Track, now: i64) ![]const u8 {
    const sources = try sourcesOf(self, allocator, io, collection, track, now);
    const list = try count(allocator, sources);
    var reads: usize = 0;
    var kept: std.ArrayList(Mention) = .empty;
    for (list) |mention| {
        const places = placesOf(sources, mention.collection);
        if (!refine(mention.count, places) or reads + places > max_refine_reads) {
            try kept.append(allocator, mention);
            continue;
        }
        reads += places;
        const found = recordsOf(self, allocator, io, track.record.uri, sources, mention.collection, now) catch |err| switch (err) {
            error.OutOfMemory => return err,
            else => {
                try kept.append(allocator, mention);
                continue;
            },
        };
        // constellation still counts some records that are gone
        if (found.len == 0) continue;
        try kept.append(allocator, .{
            .collection = mention.collection,
            .count = found.len,
            .uri = if (found.len == 1) try recordUri(allocator, mention.collection, found[0]) else null,
        });
    }
    sort(kept.items);
    return std.json.Stringify.valueAlloc(allocator, kept.items, .{ .emit_null_optional_fields = false });
}

/// Whether to read the records behind a count. One is linked directly. A few
/// found in several places may be one record counted twice: a bluesky post
/// names a track in both its link card and its text.
fn refine(total: u64, places: usize) bool {
    return total == 1 or (places > 1 and total <= page_size);
}

pub const Group = enum { record, account };

pub const Item = struct {
    uri: []const u8,
    /// how many records this stands for: 1, or the account's own
    count: u64,
};

pub const Page = struct {
    /// every record, whatever the grouping
    total: u64,
    data: []const Item,
    cursor: ?[]const u8 = null,
};

/// One page of the records behind a track's counts in `collections`, newest
/// first. Grouped by account, an account's newest record stands for all of
/// its records.
pub fn listRecords(
    self: *Mentions,
    allocator: std.mem.Allocator,
    io: std.Io,
    track_collection: []const u8,
    track: track_domain.Track,
    collections: []const []const u8,
    group: Group,
    offset: usize,
    limit: usize,
) !Page {
    const now = std.Io.Clock.real.now(io).toSeconds();
    if (!self.enter()) return error.ConstellationBusy;
    defer self.leave();
    const sources = try sourcesOf(self, allocator, io, track_collection, track, now);
    var total: u64 = 0;
    var all: std.ArrayList(Ref) = .empty;
    for (collections) |collection| {
        const found = try recordsOf(self, allocator, io, track.record.uri, sources, collection, now);
        for (found) |key| try all.append(allocator, .{ .collection = collection, .key = key });
        // a full read is exact; a cut one falls back to the count
        var counted: u64 = 0;
        for (sources) |source| {
            if (std.mem.eql(u8, source.collection, collection)) counted += source.records;
        }
        total += if (found.len < max_pages * page_size) found.len else @max(counted, found.len);
    }
    return page(allocator, all.items, group, total, offset, limit);
}

const Ref = struct {
    collection: []const u8,
    /// `{did}/{rkey}`
    key: []const u8,

    fn did(self: Ref) []const u8 {
        return self.key[0 .. std.mem.indexOfScalar(u8, self.key, '/') orelse self.key.len];
    }

    /// record keys are timestamps in nearly every app, so they sort by age
    fn newer(_: void, a: Ref, b: Ref) bool {
        const left = a.key[a.did().len..];
        const right = b.key[b.did().len..];
        return switch (std.mem.order(u8, left, right)) {
            .gt => true,
            .lt => false,
            .eq => std.mem.lessThan(u8, a.key, b.key),
        };
    }
};

fn page(allocator: std.mem.Allocator, refs: []Ref, group: Group, total: u64, offset: usize, limit: usize) !Page {
    std.mem.sort(Ref, refs, {}, Ref.newer);
    var rows: std.StringArrayHashMapUnmanaged(struct { ref: Ref, count: u64 }) = .empty;
    for (refs) |ref| {
        const key = switch (group) {
            .record => try std.fmt.allocPrint(allocator, "{s} {s}", .{ ref.collection, ref.key }),
            .account => ref.did(),
        };
        const slot = try rows.getOrPut(allocator, key);
        if (!slot.found_existing) slot.value_ptr.* = .{ .ref = ref, .count = 0 };
        slot.value_ptr.count += 1;
    }
    const start = @min(offset, rows.count());
    const end = start + @min(limit, rows.count() - start);
    const data = try allocator.alloc(Item, end - start);
    for (rows.values()[start..end], data) |row, *item| item.* = .{
        .uri = try recordUri(allocator, row.ref.collection, row.ref.key),
        .count = row.count,
    };
    return .{
        .total = total,
        .data = data,
        .cursor = if (end < rows.count()) try std.fmt.allocPrint(allocator, "{d}", .{end}) else null,
    };
}

fn recordUri(allocator: std.mem.Allocator, collection: []const u8, key: []const u8) ![]const u8 {
    const slash = std.mem.indexOfScalar(u8, key, '/') orelse return error.ConstellationShape;
    return std.fmt.allocPrint(allocator, "at://{s}/{s}/{s}", .{ key[0..slash], collection, key[slash + 1 ..] });
}

fn sourcesOf(self: *Mentions, allocator: std.mem.Allocator, io: std.Io, collection: []const u8, track: track_domain.Track, now: i64) ![]const Source {
    if (try self.sources.get(allocator, track.record.uri, now)) |kept|
        return std.json.parseFromSliceLeaky([]const Source, allocator, kept, .{});
    var targets: std.ArrayList([]const u8) = .empty;
    try targets.append(allocator, track.record.uri);
    try targets.append(allocator, try std.fmt.allocPrint(allocator, "{s}{s}", .{ page_origin, track.id }));
    if (track.legacy_id) |legacy| try targets.append(allocator, try std.fmt.allocPrint(allocator, "{s}{d}", .{ page_origin, legacy }));
    var found: std.ArrayList(Source) = .empty;
    for (targets.items) |target| {
        const url = try std.fmt.allocPrint(allocator, "{s}/links/all?target={s}", .{ constellation_url, try escape(allocator, target) });
        try add(allocator, &found, collection, target, try fetch(allocator, io, url));
    }
    self.sources.put(track.record.uri, try std.json.Stringify.valueAlloc(allocator, found.items, .{}), now + ttl_seconds, now);
    return found.items;
}

/// `{did}/{rkey}` of the newest records in `collection`, each once however
/// many places in it name the track.
fn recordsOf(self: *Mentions, allocator: std.mem.Allocator, io: std.Io, track_uri: []const u8, sources: []const Source, collection: []const u8, now: i64) ![]const []const u8 {
    const cache_key = try std.fmt.allocPrint(allocator, "{s} {s}", .{ track_uri, collection });
    if (try self.records.get(allocator, cache_key, now)) |kept|
        return std.json.parseFromSliceLeaky([]const []const u8, allocator, kept, .{});
    var found: std.StringArrayHashMapUnmanaged(void) = .empty;
    var pages: usize = 0;
    for (sources) |source| {
        if (!std.mem.eql(u8, source.collection, collection)) continue;
        var cursor: ?[]const u8 = null;
        while (pages < max_pages) {
            pages += 1;
            const url = try std.fmt.allocPrint(allocator, "{s}/xrpc/blue.microcosm.links.getBacklinks?subject={s}&source={s}&limit={d}{s}{s}", .{
                constellation_url,
                try escape(allocator, source.target),
                try escape(allocator, try std.fmt.allocPrint(allocator, "{s}:{s}", .{ collection, std.mem.trimStart(u8, source.path, ".") })),
                page_size,
                if (cursor == null) "" else "&cursor=",
                if (cursor) |value| try escape(allocator, value) else "",
            });
            cursor = try addRecords(allocator, &found, collection, try fetch(allocator, io, url));
            if (cursor == null) break;
        }
    }
    self.records.put(cache_key, try std.json.Stringify.valueAlloc(allocator, found.keys(), .{}), now + ttl_seconds, now);
    return found.keys();
}

fn fetch(allocator: std.mem.Allocator, io: std.Io, url: []const u8) ![]const u8 {
    // a fresh client per read: std.http keeps the clock and roots of its
    // first dial for its whole life (see net/pinned_tls.zig)
    var transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent);
    defer transport.deinit();
    var result = try transport.fetch(.{
        .url = url,
        .accept = "application/json",
        .max_response_size = max_response_bytes,
        .on_redirect = .refuse,
        .deadline_ns = deadline_ns,
    });
    defer result.deinit(transport.allocator);
    if (result.status != .ok) return error.ConstellationRefused;
    return allocator.dupe(u8, result.body);
}

fn escape(allocator: std.mem.Allocator, value: []const u8) ![]const u8 {
    var out: std.Io.Writer.Allocating = .init(allocator);
    std.Uri.Component.percentEncode(&out.writer, value, struct {
        fn plain(c: u8) bool {
            return std.ascii.isAlphanumeric(c) or c == '-' or c == '.' or c == '_' or c == '~';
        }
    }.plain) catch return error.OutOfMemory;
    return out.written();
}

/// Adds the places in one `/links/all` answer, skipping plyr's own records.
pub fn add(allocator: std.mem.Allocator, found: *std.ArrayList(Source), track_collection: []const u8, target: []const u8, body: []const u8) !void {
    const own = ownNamespace(track_collection);
    const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
    if (parsed != .object) return error.ConstellationShape;
    const links = parsed.object.get("links") orelse return error.ConstellationShape;
    if (links != .object) return error.ConstellationShape;
    var collections = links.object.iterator();
    while (collections.next()) |entry| {
        const name = entry.key_ptr.*;
        if (std.mem.startsWith(u8, name, own) or !validNsid(name) or entry.value_ptr.* != .object) continue;
        var paths = entry.value_ptr.object.iterator();
        while (paths.next()) |path| {
            if (path.value_ptr.* != .object) continue;
            const records = path.value_ptr.object.get("records") orelse continue;
            if (records != .integer or records.integer <= 0) continue;
            try found.append(allocator, .{ .collection = name, .path = path.key_ptr.*, .target = target, .records = @intCast(records.integer) });
        }
    }
}

/// Adds the records in one `getBacklinks` answer; returns its cursor.
fn addRecords(allocator: std.mem.Allocator, found: *std.StringArrayHashMapUnmanaged(void), collection: []const u8, body: []const u8) !?[]const u8 {
    const Answer = struct {
        records: []const struct { did: []const u8, collection: []const u8, rkey: []const u8 },
        cursor: ?[]const u8 = null,
    };
    const answer = std.json.parseFromSliceLeaky(Answer, allocator, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => return error.ConstellationShape,
    };
    for (answer.records) |record| {
        if (!std.mem.eql(u8, record.collection, collection) or zat.Did.parse(record.did) == null or zat.Rkey.parse(record.rkey) == null) continue;
        try found.put(allocator, try std.fmt.allocPrint(allocator, "{s}/{s}", .{ record.did, record.rkey }), {});
    }
    // an empty page with a cursor is constellation skipping records that are gone
    return if (answer.records.len == 0) null else answer.cursor;
}

/// The sources summed per collection, most first.
pub fn count(allocator: std.mem.Allocator, sources: []const Source) ![]Mention {
    var totals: std.StringArrayHashMapUnmanaged(u64) = .empty;
    for (sources) |source| {
        const slot = try totals.getOrPutValue(allocator, source.collection, 0);
        slot.value_ptr.* += source.records;
    }
    const list = try allocator.alloc(Mention, totals.count());
    for (totals.keys(), totals.values(), list) |name, total, *item| item.* = .{ .collection = name, .count = total };
    sort(list);
    return list;
}

fn placesOf(sources: []const Source, collection: []const u8) usize {
    var places: usize = 0;
    for (sources) |source| {
        if (std.mem.eql(u8, source.collection, collection)) places += 1;
    }
    return places;
}

fn sort(list: []Mention) void {
    std.mem.sort(Mention, list, {}, struct {
        fn before(_: void, a: Mention, b: Mention) bool {
            return if (a.count != b.count) a.count > b.count else std.mem.lessThan(u8, a.collection, b.collection);
        }
    }.before);
}

/// `fm.plyr.` for `fm.plyr.track`
fn ownNamespace(track_collection: []const u8) []const u8 {
    const last = std.mem.lastIndexOfScalar(u8, track_collection, '.') orelse return track_collection;
    return track_collection[0 .. last + 1];
}

/// at least three dot-separated parts of letters, digits and hyphens
pub fn validNsid(name: []const u8) bool {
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
    var found: std.ArrayList(Source) = .empty;
    try add(a, &found, "fm.plyr.track", "https://plyr.fm/track/76",
        \\{"links":{"fm.plyr.like":{".subject.uri":{"records":30,"distinct_dids":30}},
        \\"app.bsky.feed.post":{".embed.external.uri":{"records":1,"distinct_dids":1},".embed.media.external.uri":{"records":1,"distinct_dids":1}},
        \\"fm.teal.feed.play":{".originUrl":{"records":8,"distinct_dids":2}},
        \\"fm.teal.actor.status":{".item.originUri":{"records":0,"distinct_dids":0}},
        \\"<script>":{".x":{"records":5}}}}
    );
    try add(a, &found, "fm.plyr.track", "at://did:plc:a/fm.plyr.track/3k",
        \\{"links":{"fm.teal.feed.play":{".originUri":{"records":9,"distinct_dids":4}}}}
    );
    const list = try count(a, found.items);
    try std.testing.expectEqual(@as(usize, 2), list.len);
    try std.testing.expectEqualStrings("fm.teal.feed.play", list[0].collection);
    try std.testing.expectEqual(@as(u64, 17), list[0].count);
    try std.testing.expectEqualStrings("app.bsky.feed.post", list[1].collection);
    try std.testing.expectEqual(@as(u64, 2), list[1].count);
    try std.testing.expectEqual(@as(usize, 2), placesOf(found.items, "app.bsky.feed.post"));
}

test "a reply that isn't constellation's shape is refused" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var found: std.ArrayList(Source) = .empty;
    try std.testing.expectError(error.ConstellationShape, add(a, &found, "fm.plyr.track", "t", "[]"));
    try std.testing.expectError(error.ConstellationShape, add(a, &found, "fm.plyr.track", "t", "{\"links\":[]}"));
    var records: std.StringArrayHashMapUnmanaged(void) = .empty;
    try std.testing.expectError(error.ConstellationShape, addRecords(a, &records, "app.bsky.feed.post", "{\"links\":[]}"));
}

test "a post naming a track in its card and its text is one record" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const post = "app.bsky.feed.post";
    var found: std.StringArrayHashMapUnmanaged(void) = .empty;
    try std.testing.expectEqualStrings("060001", (try addRecords(a, &found, post,
        \\{"total":3,"records":[{"did":"did:plc:a","collection":"app.bsky.feed.post","rkey":"3mzwglgeivk2b"},
        \\{"did":"did:plc:b","collection":"app.bsky.feed.post","rkey":"3mbjwld44cc2m"}],"cursor":"060001"}
    )).?);
    try std.testing.expectEqual(null, try addRecords(a, &found, post,
        \\{"total":3,"records":[{"did":"did:plc:a","collection":"app.bsky.feed.post","rkey":"3mzwglgeivk2b"},
        \\{"did":"nope","collection":"app.bsky.feed.post","rkey":"3mzwglgeivk2c"},
        \\{"did":"did:plc:c","collection":"other.app.thing","rkey":"3mzwglgeivk2d"}],"cursor":null}
    ));
    // an empty page ends the read even when it names a next one
    try std.testing.expectEqual(null, try addRecords(a, &found, post, "{\"total\":1,\"records\":[],\"cursor\":\"0a\"}"));
    try std.testing.expectEqual(@as(usize, 2), found.count());
}

test "small or doubled counts read their records; large ones stay sums" {
    try std.testing.expect(refine(1, 1));
    try std.testing.expect(refine(11, 3));
    try std.testing.expect(!refine(11, 1));
    try std.testing.expect(!refine(500, 2));
}

test "records page newest first, one per record or one per account" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var refs = [_]Ref{
        .{ .collection = "fm.teal.feed.play", .key = "did:plc:a/3m1" },
        .{ .collection = "fm.teal.feed.play", .key = "did:plc:b/3m2" },
        .{ .collection = "fm.teal.alpha.feed.play", .key = "did:plc:a/3m3" },
    };
    const first = try page(a, &refs, .record, 3, 0, 2);
    try std.testing.expectEqualStrings("at://did:plc:a/fm.teal.alpha.feed.play/3m3", first.data[0].uri);
    try std.testing.expectEqualStrings("at://did:plc:b/fm.teal.feed.play/3m2", first.data[1].uri);
    try std.testing.expectEqualStrings("2", first.cursor.?);
    const last = try page(a, &refs, .record, 3, 2, 2);
    try std.testing.expectEqual(@as(usize, 1), last.data.len);
    try std.testing.expectEqual(null, last.cursor);
    const people = try page(a, &refs, .account, 3, 0, 25);
    try std.testing.expectEqual(@as(usize, 2), people.data.len);
    try std.testing.expectEqualStrings("at://did:plc:a/fm.teal.alpha.feed.play/3m3", people.data[0].uri);
    try std.testing.expectEqual(@as(u64, 2), people.data[0].count);
    try std.testing.expectEqual(@as(usize, 0), (try page(a, &refs, .record, 3, 99, 2)).data.len);
}

test "a query value keeps nothing that could end it" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    try std.testing.expectEqualStrings("a%26b%23c%5Bd%5D.uri", try escape(arena_state.allocator(), "a&b#c[d].uri"));
}

test "the namespace is the track collection's" {
    try std.testing.expectEqualStrings("fm.plyr.", ownNamespace("fm.plyr.track"));
    try std.testing.expectEqualStrings("fm.plyr.dev.", ownNamespace("fm.plyr.dev.track"));
}
