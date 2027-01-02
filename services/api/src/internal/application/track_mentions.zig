//! Records in other apps that point at a track (a teal.fm play, a bluesky
//! post, a DJ set), counted per collection. The counts come from
//! constellation (https://constellation.microcosm.blue), a public backlink
//! index run on one small machine, so plyr asks it from here and never from
//! browsers: once per track every two minutes and only while people look at it,
//! at most two at a time, with a user agent naming plyr.fm and how to reach it.
//! Crawlers are most of the asking and never cause a read. Counts a few minutes
//! old answer while they are read again on the side; older ones are read again
//! first, so a post shows up for whoever follows it here. With none kept, the
//! counts answer an empty list when anything goes wrong. The records behind one
//! count are read only when someone opens them, or when the count is too small
//! to trust or to need a list (see `refine`).
//!
//! No app is named here: whatever links a track is counted under the app whose
//! record it is (see `appOf`). A blog post's title and page are read from its
//! record through slingshot, constellation's sibling.

const std = @import("std");
const zat = @import("zat");
const track_domain = @import("../domain/track.zig");
const TextCache = @import("../space/text_cache.zig").TextCache;

pub const constellation_url = "https://constellation.microcosm.blue";
pub const slingshot_url = "https://slingshot.microcosm.blue";
pub const user_agent = "plyr.fm (+https://plyr.fm; @plyr.fm)";
/// how long links are used without asking again
pub const ttl_seconds: i64 = 2 * 60;
/// how long past that they still answer at once, while they are read again
const aside_seconds: i64 = 8 * 60;
/// how long past `ttl_seconds` they answer when they can't be read again
const stale_seconds: i64 = 24 * 60 * 60;
/// a failed or skipped read is not asked again for this long
pub const retry_seconds: i64 = 5 * 60;
/// titles and pages of blog posts, which rarely change
const document_seconds: i64 = 60 * 60;
const max_in_flight = 2;
const max_response_bytes = 256 * 1024;
const page_size = 100;
/// the newest records kept per collection; the count still says how many exist
const max_pages = 10;
/// record reads one summary may add to its `/links/all` reads
const max_refine_reads = 8;
const deadline_ns = 4 * std.time.ns_per_s;
const max_record_bytes = 1024 * 1024;
/// a track's page, and the player that blogs and sites embed; each is linked
/// by record id, or by number from before the move to record ids
const page_forms = [_][]const u8{ "https://plyr.fm/track/", "https://plyr.fm/embed/track/" };
/// standard.site's blog post, which many apps write; its `content` is in the
/// writing app's own format
pub const document_collection = "site.standard.document";
/// posts described per page: each is a read of its own, and one more for its blog
const max_documents = 10;
/// moderation.plyr.fm posts its decisions on Bluesky with a link to each
/// track. Those are plyr's own, not a mention.
pub const moderation_did = "did:plc:xnk7t5cvnnvzkmbf7wpss527";
const post_collection = "app.bsky.feed.post";
/// What an account is doing now (`fm.teal.actor.status`): one record, written
/// over by whatever comes next. A play is what stays of it.
const status_suffix = ".actor.status";
/// the newest records named per account and app; the counts still cover all
const max_named = 10;

pub const Mentions = struct {
    /// the counts answered per track
    summaries: TextCache,
    /// who is behind them per track, a row per account and app
    accounts: TextCache,
    /// where each track's links are, by track
    sources: TextCache,
    /// record keys per track, collection and app
    records: TextCache,
    /// titles and pages of blog posts, and the addresses of blogs, by uri
    documents: TextCache,
    /// kept, so only the first read in a while makes a new connection
    transport: zat.HttpTransport,
    url: []const u8 = constellation_url,
    records_url: []const u8 = slingshot_url,
    in_flight: std.atomic.Value(u32) = .init(0),

    pub fn init(allocator: std.mem.Allocator, io: std.Io) Mentions {
        return .{
            .summaries = .init(allocator, io, 4096),
            .accounts = .init(allocator, io, 4096),
            .sources = .init(allocator, io, 4096),
            .records = .init(allocator, io, 512),
            .documents = .init(allocator, io, 1024),
            .transport = .initWithUserAgent(io, allocator, user_agent),
        };
    }

    pub fn deinit(self: *Mentions) void {
        self.transport.deinit();
        self.summaries.deinit();
        self.accounts.deinit();
        self.sources.deinit();
        self.records.deinit();
        self.documents.deinit();
    }

    fn kept(self: *Mentions, what: Asked) *TextCache {
        return switch (what) {
            .counts => &self.summaries,
            .accounts => &self.accounts,
        };
    }

    fn enter(self: *Mentions) bool {
        if (self.in_flight.fetchAdd(1, .acq_rel) < max_in_flight) return true;
        self.leave();
        return false;
    }

    fn leave(self: *Mentions) void {
        _ = self.in_flight.fetchSub(1, .acq_rel);
    }

    fn fetch(self: *Mentions, allocator: std.mem.Allocator, url: []const u8, max_bytes: usize) ![]const u8 {
        var result = try self.transport.fetch(.{
            .url = url,
            .accept = "application/json",
            .max_response_size = max_bytes,
            .on_redirect = .refuse,
            .deadline_ns = deadline_ns,
        });
        defer result.deinit(self.transport.allocator);
        if (result.status != .ok) return error.ConstellationRefused;
        return allocator.dupe(u8, result.body);
    }
};

/// `app` wrote the records, as the start of its NSIDs: `pub.leaflet`. `uri`
/// names the record when there is exactly one.
pub const Mention = struct { collection: []const u8, app: []const u8, count: u64, uri: ?[]const u8 = null };

/// One place constellation found links: `path` in `collection`'s records,
/// naming `target`.
pub const Source = struct {
    collection: []const u8,
    path: []const u8,
    target: []const u8,
    records: u64,

    /// every app when `app` is null
    fn in(self: Source, collection: []const u8, app: ?[]const u8) bool {
        return std.mem.eql(u8, self.collection, collection) and
            (app == null or std.mem.eql(u8, app.?, appOf(self.collection, self.path)));
    }
};

/// The app that wrote a record, from where in it the link is: `app.bsky` for
/// `app.bsky.feed.post`. A standard.site post names the app that wrote it by
/// the types inside `content`, which constellation puts in the path:
/// `.content.items[blog.pckt.block.iframe].url`.
pub fn appOf(collection: []const u8, path: []const u8) []const u8 {
    if (std.mem.eql(u8, collection, document_collection) and std.mem.startsWith(u8, path, ".content")) {
        var rest = path;
        while (std.mem.findScalar(u8, rest, '[')) |open| {
            rest = rest[open + 1 ..];
            const name = rest[0 .. std.mem.findAny(u8, rest, "#]") orelse rest.len];
            if (validNsid(name)) return authority(name);
        }
    }
    return authority(collection);
}

/// the first two parts of an NSID
pub fn authority(nsid: []const u8) []const u8 {
    const first = std.mem.findScalar(u8, nsid, '.') orelse return nsid;
    const second = std.mem.findScalarPos(u8, nsid, first + 1, '.') orelse return nsid;
    return nsid[0..second];
}

/// The track whose mentions are read.
const Subject = struct {
    /// the collection it is in, whose namespace is plyr's own
    collection: []const u8,
    uri: []const u8,
    id: []const u8,
    legacy_id: ?i32,

    fn of(collection: []const u8, track: track_domain.Track) Subject {
        return .{ .collection = collection, .uri = track.record.uri, .id = track.id, .legacy_id = track.legacy_id };
    }
};

pub const Asker = enum { person, crawler };

const Asked = enum { counts, accounts };

/// The JSON array of mentions for `track`.
pub fn forTrack(self: *Mentions, allocator: std.mem.Allocator, io: std.Io, collection: []const u8, track: track_domain.Track, asker: Asker) ![]const u8 {
    return about(self, allocator, io, collection, track, asker, .counts);
}

/// A JSON array about `track`, kept or read from constellation. Never fails for constellation's sake: a failed or skipped read keeps and
/// answers what was there, or `[]`, for `retry_seconds`. A crawler gets what is
/// kept: Bluesky's opens a track's page as someone writes a post about it, and
/// a read then would keep the counts from just before the post.
fn about(self: *Mentions, allocator: std.mem.Allocator, io: std.Io, collection: []const u8, track: track_domain.Track, asker: Asker, what: Asked) ![]const u8 {
    const cache = self.kept(what);
    const subject: Subject = .of(collection, track);
    const now = std.Io.Clock.real.now(io).toSeconds();
    const recent = try cache.getStale(allocator, subject.uri, now, aside_seconds);
    const kept = recent orelse try cache.getStale(allocator, subject.uri, now, stale_seconds);
    if (asker == .crawler) return if (kept) |found| found.text else "[]";
    if (kept) |found| {
        if (!found.stale) return found.text;
        // kept anew first, so one read runs however many ask
        cache.put(subject.uri, found.text, now + retry_seconds, now);
        if (recent == null) return try read(self, allocator, subject, now, what) orelse found.text;
        readAside(self, subject, now, what);
        return found.text;
    }
    if (try read(self, allocator, subject, now, what)) |body| return body;
    cache.put(subject.uri, "[]", now + retry_seconds, now);
    return "[]";
}

/// What constellation says now, kept for the next request; null when it can't
/// be asked.
fn read(self: *Mentions, allocator: std.mem.Allocator, subject: Subject, now: i64, what: Asked) !?[]const u8 {
    if (!self.enter()) return null;
    defer self.leave();
    const body = (switch (what) {
        .counts => summarize(self, allocator, subject, now),
        .accounts => accountsOf(self, allocator, subject, now),
    }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => {
            std.log.warn("constellation read failed for {s}: {s}", .{ subject.uri, @errorName(err) });
            return null;
        },
    };
    self.kept(what).put(subject.uri, body, now + ttl_seconds, now);
    return body;
}

fn readAside(self: *Mentions, subject: Subject, now: i64, what: Asked) void {
    var arena: std.heap.ArenaAllocator = .init(std.heap.smp_allocator);
    const thread = spawn: {
        var owned = subject;
        owned.collection = arena.allocator().dupe(u8, subject.collection) catch |err| break :spawn err;
        owned.uri = arena.allocator().dupe(u8, subject.uri) catch |err| break :spawn err;
        owned.id = arena.allocator().dupe(u8, subject.id) catch |err| break :spawn err;
        break :spawn std.Thread.spawn(.{}, struct {
            fn run(mentions: *Mentions, memory: std.heap.ArenaAllocator, wanted: Subject, at: i64, wanted_what: Asked) void {
                var held = memory;
                defer held.deinit();
                _ = read(mentions, held.allocator(), wanted, at, wanted_what) catch |err| std.log.info("mentions of {s} not reread: {}", .{ wanted.uri, err });
            }
        }.run, .{ self, arena, owned, now, what });
    } catch return arena.deinit();
    thread.detach();
}

fn summarize(self: *Mentions, allocator: std.mem.Allocator, subject: Subject, now: i64) ![]const u8 {
    const sources = try sourcesOf(self, allocator, subject, now);
    const list = try count(allocator, sources);
    var reads: usize = 0;
    var kept: std.ArrayList(Mention) = .empty;
    for (list) |mention| {
        const places = placesOf(sources, mention.collection, mention.app);
        if (!refine(mention, places) or reads + places > max_refine_reads) {
            try kept.append(allocator, mention);
            continue;
        }
        reads += places;
        const found = recordsOf(self, allocator, subject.uri, sources, mention.collection, mention.app, now) catch |err| switch (err) {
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
            .app = mention.app,
            .count = found.len,
            .uri = if (found.len == 1) try recordUri(allocator, mention.collection, found[0]) else null,
        });
    }
    sort(kept.items);
    return std.json.Stringify.valueAlloc(allocator, kept.items, .{ .emit_null_optional_fields = false });
}

/// Whether to read the records behind a count. One is linked directly. A few
/// found in several places may be one record counted twice: a bluesky post
/// names a track in both its link card and its text. Posts are always read,
/// since only their records say which are plyr's own.
fn refine(mention: Mention, places: usize) bool {
    return mention.count == 1 or
        (mention.count <= page_size and (places > 1 or std.mem.eql(u8, mention.collection, post_collection)));
}

pub const Kind = struct { collection: []const u8, count: u64 };

/// Everything one account did in one app, and its newest records.
pub const Account = struct {
    did: []const u8,
    app: []const u8,
    kinds: []Kind,
    records: []Named,
};

pub const Named = struct {
    uri: []const u8,
    /// a blog post's
    title: ?[]const u8 = null,
    url: ?[]const u8 = null,
};

pub const Accounts = struct {
    /// how many rows there are
    total: usize,
    data: []Account,
    cursor: ?[]const u8 = null,
};

/// One page of who is behind a track's mentions, a row per account and app,
/// newest first. `total` is the rows in every page, so a count and the list it
/// opens agree.
pub fn listAccounts(
    self: *Mentions,
    allocator: std.mem.Allocator,
    io: std.Io,
    collection: []const u8,
    track: track_domain.Track,
    asker: Asker,
    offset: usize,
    limit: usize,
) !Accounts {
    const all = try std.json.parseFromSliceLeaky([]Account, allocator, try about(self, allocator, io, collection, track, asker, .accounts), .{});
    const start = @min(offset, all.len);
    var end = start;
    var documents: usize = 0;
    while (end < all.len and end - start < limit) : (end += 1) {
        var posts: usize = 0;
        for (all[end].records) |named| posts += @intFromBool(isDocument(named.uri));
        if (documents > 0 and documents + posts > max_documents) break;
        documents += posts;
    }
    const data = all[start..end];
    const now = std.Io.Clock.real.now(io).toSeconds();
    if (asker == .person) for (data) |account| for (account.records) |*named| {
        if (!isDocument(named.uri)) continue;
        const document = try documentOf(self, allocator, named.uri, now);
        named.title = document.title;
        named.url = document.url;
    };
    return .{ .total = all.len, .data = data, .cursor = if (end < all.len) try allocator.print("{d}", .{end}) else null };
}

fn isDocument(uri: []const u8) bool {
    const at = zat.AtUri.parse(uri) orelse return false;
    return std.mem.eql(u8, at.collection() orelse return false, document_collection);
}

fn accountsOf(self: *Mentions, allocator: std.mem.Allocator, subject: Subject, now: i64) ![]const u8 {
    const sources = try sourcesOf(self, allocator, subject, now);
    var refs: std.ArrayList(Ref) = .empty;
    for (try count(allocator, sources)) |mention| {
        const found = try recordsOf(self, allocator, subject.uri, sources, mention.collection, mention.app, now);
        for (found) |key| try refs.append(allocator, .{ .collection = mention.collection, .app = mention.app, .key = key });
    }
    return std.json.Stringify.valueAlloc(allocator, try groupAccounts(allocator, refs.items), .{ .emit_null_optional_fields = false });
}

fn groupAccounts(allocator: std.mem.Allocator, refs: []Ref) ![]const Account {
    std.mem.sort(Ref, refs, {}, Ref.newer);
    var rows: std.array_hash_map.String(struct { kinds: std.ArrayList(Kind) = .empty, records: std.ArrayList(Named) = .empty }) = .empty;
    var seen: std.array_hash_map.String(void) = .empty;
    for (refs) |ref| {
        // one thing written to two collections has one key: a leaflet post is
        // both a pub.leaflet.document and a site.standard.document
        if (ref.made() != null and (try seen.getOrPut(allocator, try allocator.print("{s} {s}", .{ ref.app, ref.key }))).found_existing) continue;
        const row = try rows.getOrPut(allocator, try allocator.print("{s} {s}", .{ ref.did(), ref.app }));
        if (!row.found_existing) row.value_ptr.* = .{};
        for (row.value_ptr.kinds.items) |*kind| {
            if (!std.mem.eql(u8, kind.collection, ref.collection)) continue;
            kind.count += 1;
            break;
        } else try row.value_ptr.kinds.append(allocator, .{ .collection = ref.collection, .count = 1 });
        if (row.value_ptr.records.items.len < max_named)
            try row.value_ptr.records.append(allocator, .{ .uri = try recordUri(allocator, ref.collection, ref.key) });
    }
    const accounts = try allocator.alloc(Account, rows.count());
    for (rows.keys(), rows.values(), accounts) |key, row, *account| {
        const space = std.mem.findScalar(u8, key, ' ').?;
        account.* = .{ .did = key[0..space], .app = key[space + 1 ..], .kinds = row.kinds.items, .records = row.records.items };
    }
    return accounts;
}

pub const Group = enum { record, account };

pub const Item = struct {
    uri: []const u8,
    /// how many records this stands for: 1, or the account's own
    count: u64,
    /// a blog post's
    title: ?[]const u8 = null,
    url: ?[]const u8 = null,
};

pub const Page = struct {
    /// every record, whatever the grouping
    total: u64,
    data: []Item,
    cursor: ?[]const u8 = null,
};

/// One page of the records behind a track's counts in `collections`, by `app`
/// when one is named, newest first. Grouped by account, an account's newest record stands for all of
/// its records.
pub fn listRecords(
    self: *Mentions,
    allocator: std.mem.Allocator,
    io: std.Io,
    track_collection: []const u8,
    track: track_domain.Track,
    collections: []const []const u8,
    app: ?[]const u8,
    group: Group,
    offset: usize,
    limit: usize,
) !Page {
    const now = std.Io.Clock.real.now(io).toSeconds();
    const described = group == .record and collections.len == 1 and std.mem.eql(u8, collections[0], document_collection);
    const found = try find(self, allocator, track_collection, track, collections, app, group, offset, if (described) @min(limit, max_documents) else limit, now);
    if (described) for (found.data) |*item| {
        const document = try documentOf(self, allocator, item.uri, now);
        item.title = document.title;
        item.url = document.url;
    };
    return found;
}

fn find(
    self: *Mentions,
    allocator: std.mem.Allocator,
    track_collection: []const u8,
    track: track_domain.Track,
    collections: []const []const u8,
    app: ?[]const u8,
    group: Group,
    offset: usize,
    limit: usize,
    now: i64,
) !Page {
    if (!self.enter()) return error.ConstellationBusy;
    defer self.leave();
    const sources = try sourcesOf(self, allocator, .of(track_collection, track), now);
    var total: u64 = 0;
    var all: std.ArrayList(Ref) = .empty;
    for (collections) |collection| {
        const found = try recordsOf(self, allocator, track.record.uri, sources, collection, app, now);
        for (found) |key| try all.append(allocator, .{ .collection = collection, .key = key });
        // a full read is exact; a cut one falls back to the count
        var counted: u64 = 0;
        for (sources) |source| {
            if (source.in(collection, app)) counted += source.records;
        }
        total += if (found.len < max_pages * page_size) found.len else @max(counted, found.len);
    }
    return page(allocator, all.items, group, total, offset, limit);
}

const Ref = struct {
    collection: []const u8,
    app: []const u8 = "",
    /// `{did}/{rkey}`
    key: []const u8,

    fn did(self: Ref) []const u8 {
        return self.key[0 .. std.mem.findScalar(u8, self.key, '/') orelse self.key.len];
    }

    /// When it was made, by its key; null for a key like `self`.
    fn made(self: Ref) ?zat.Tid {
        return zat.Tid.parse(self.key[@min(self.did().len + 1, self.key.len)..]);
    }

    /// Record keys are timestamps in nearly every app, so they sort by age;
    /// the others go last. Of two with one key, the blog post that says where
    /// its page is goes first.
    fn newer(_: void, a: Ref, b: Ref) bool {
        if ((a.made() == null) != (b.made() == null)) return a.made() != null;
        return switch (std.mem.order(u8, a.key[a.did().len..], b.key[b.did().len..])) {
            .gt => true,
            .lt => false,
            .eq => switch (std.mem.order(u8, a.key, b.key)) {
                .lt => true,
                .gt => false,
                .eq => std.mem.eql(u8, a.collection, document_collection) and !std.mem.eql(u8, b.collection, document_collection),
            },
        };
    }
};

fn page(allocator: std.mem.Allocator, refs: []Ref, group: Group, total: u64, offset: usize, limit: usize) !Page {
    std.mem.sort(Ref, refs, {}, Ref.newer);
    var rows: std.array_hash_map.String(struct { ref: Ref, count: u64 }) = .empty;
    for (refs) |ref| {
        const key = switch (group) {
            .record => try allocator.print("{s} {s}", .{ ref.collection, ref.key }),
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
        .cursor = if (end < rows.count()) try allocator.print("{d}", .{end}) else null,
    };
}

fn recordUri(allocator: std.mem.Allocator, collection: []const u8, key: []const u8) ![]const u8 {
    const slash = std.mem.findScalar(u8, key, '/') orelse return error.ConstellationShape;
    return allocator.print("at://{s}/{s}/{s}", .{ key[0..slash], collection, key[slash + 1 ..] });
}

fn sourcesOf(self: *Mentions, allocator: std.mem.Allocator, subject: Subject, now: i64) ![]const Source {
    if (try self.sources.get(allocator, subject.uri, now)) |kept|
        return std.json.parseFromSliceLeaky([]const Source, allocator, kept, .{});
    var targets: std.ArrayList([]const u8) = .empty;
    try targets.append(allocator, subject.uri);
    for (page_forms) |form| {
        try targets.append(allocator, try allocator.print("{s}{s}", .{ form, subject.id }));
        if (subject.legacy_id) |legacy| try targets.append(allocator, try allocator.print("{s}{d}", .{ form, legacy }));
    }
    var found: std.ArrayList(Source) = .empty;
    for (targets.items) |target| {
        const url = try allocator.print("{s}/links/all?target={s}", .{ self.url, try escape(allocator, target) });
        try add(allocator, &found, subject.collection, target, try self.fetch(allocator, url, max_response_bytes));
    }
    self.sources.put(subject.uri, try std.json.Stringify.valueAlloc(allocator, found.items, .{}), now + ttl_seconds, now);
    return found.items;
}

/// `{did}/{rkey}` of the newest records in `collection`, each once however
/// many places in it name the track.
fn recordsOf(self: *Mentions, allocator: std.mem.Allocator, track_uri: []const u8, sources: []const Source, collection: []const u8, app: ?[]const u8, now: i64) ![]const []const u8 {
    const cache_key = try allocator.print("{s} {s} {s}", .{ track_uri, collection, app orelse "" });
    if (try self.records.get(allocator, cache_key, now)) |kept|
        return std.json.parseFromSliceLeaky([]const []const u8, allocator, kept, .{});
    var found: std.array_hash_map.String(void) = .empty;
    var pages: usize = 0;
    for (sources) |source| {
        if (!source.in(collection, app)) continue;
        var cursor: ?[]const u8 = null;
        while (pages < max_pages) {
            pages += 1;
            const url = try allocator.print("{s}/xrpc/blue.microcosm.links.getBacklinks?subject={s}&source={s}&limit={d}{s}{s}", .{
                self.url,
                try escape(allocator, source.target),
                try escape(allocator, try allocator.print("{s}:{s}", .{ collection, std.mem.trimStart(u8, source.path, ".") })),
                page_size,
                if (cursor == null) "" else "&cursor=",
                if (cursor) |value| try escape(allocator, value) else "",
            });
            cursor = try addRecords(allocator, &found, collection, try self.fetch(allocator, url, max_response_bytes));
            if (cursor == null) break;
        }
    }
    self.records.put(cache_key, try std.json.Stringify.valueAlloc(allocator, found.keys(), .{}), now + ttl_seconds, now);
    return found.keys();
}

const Document = struct { title: ?[]const u8 = null, url: ?[]const u8 = null };

/// A post's title and page. One that can't be read has neither, and is asked
/// again after `retry_seconds`.
fn documentOf(self: *Mentions, allocator: std.mem.Allocator, uri: []const u8, now: i64) !Document {
    if (try self.documents.get(allocator, uri, now)) |kept| return std.json.parseFromSliceLeaky(Document, allocator, kept, .{});
    var kept_for = document_seconds;
    const document = readDocument(self, allocator, uri, now) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => failed: {
            std.log.info("blog post {s} not read: {s}", .{ uri, @errorName(err) });
            kept_for = retry_seconds;
            break :failed Document{};
        },
    };
    self.documents.put(uri, try std.json.Stringify.valueAlloc(allocator, document, .{}), now + kept_for, now);
    return document;
}

fn readDocument(self: *Mentions, allocator: std.mem.Allocator, uri: []const u8, now: i64) !Document {
    const post = try readRecord(self, allocator, uri);
    const site = text(post, "site") orelse return describe(post, null);
    if (!std.mem.startsWith(u8, site, "at://")) return .{ .title = describe(post, null).title, .url = try pageUrl(allocator, site, text(post, "path")) };
    const base = try self.documents.get(allocator, site, now) orelse read: {
        const address = text(try readRecord(self, allocator, site), "url") orelse return describe(post, null);
        self.documents.put(site, address, now + document_seconds, now);
        break :read address;
    };
    return describe(post, try pageUrl(allocator, base, text(post, "path")));
}

/// a labelled post is listed without its title
fn describe(post: std.json.Value, url: ?[]const u8) Document {
    const labels = post.object.get("labels");
    const labelled = labels != null and labels.? == .object and if (labels.?.object.get("values")) |values| values == .array and values.array.items.len > 0 else false;
    return .{ .title = if (labelled) null else text(post, "title"), .url = url };
}

/// standard.site: a post's page is its blog's address and its path
pub fn pageUrl(allocator: std.mem.Allocator, site: []const u8, path: ?[]const u8) !?[]const u8 {
    const rest = path orelse return null;
    if (!std.mem.startsWith(u8, site, "https://") or site.len == "https://".len) return null;
    for ([_][]const u8{ site, rest }) |part| for (part) |c| if (c <= ' ' or c == 127 or c == '\\') return null;
    return try allocator.print("{s}/{s}", .{ std.mem.trimEnd(u8, site, "/"), std.mem.trimStart(u8, rest, "/") });
}

fn readRecord(self: *Mentions, allocator: std.mem.Allocator, uri: []const u8) !std.json.Value {
    const at = zat.AtUri.parse(uri) orelse return error.RecordShape;
    const url = try allocator.print("{s}/xrpc/com.atproto.repo.getRecord?repo={s}&collection={s}&rkey={s}", .{
        self.records_url,
        try escape(allocator, at.authority()),
        try escape(allocator, at.collection() orelse return error.RecordShape),
        try escape(allocator, at.rkey() orelse return error.RecordShape),
    });
    const answer = try std.json.parseFromSliceLeaky(std.json.Value, allocator, try self.fetch(allocator, url, max_record_bytes), .{});
    if (answer != .object) return error.RecordShape;
    const value = answer.object.get("value") orelse return error.RecordShape;
    return if (value == .object) value else error.RecordShape;
}

fn text(record: std.json.Value, name: []const u8) ?[]const u8 {
    const value = record.object.get(name) orelse return null;
    return if (value == .string and value.string.len > 0) value.string else null;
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

/// Adds the places in one `/links/all` answer, skipping plyr's own records
/// and the ones that only say what someone is doing now.
pub fn add(allocator: std.mem.Allocator, found: *std.ArrayList(Source), track_collection: []const u8, target: []const u8, body: []const u8) !void {
    const own = ownNamespace(track_collection);
    const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
    if (parsed != .object) return error.ConstellationShape;
    const links = parsed.object.get("links") orelse return error.ConstellationShape;
    if (links != .object) return error.ConstellationShape;
    var collections = links.object.iterator();
    while (collections.next()) |entry| {
        const name = entry.key_ptr.*;
        if (std.mem.startsWith(u8, name, own) or std.mem.endsWith(u8, name, status_suffix) or !validNsid(name) or entry.value_ptr.* != .object) continue;
        var paths = entry.value_ptr.object.iterator();
        while (paths.next()) |path| {
            if (path.value_ptr.* != .object) continue;
            const records = path.value_ptr.object.get("records") orelse continue;
            if (records != .integer or records.integer <= 0) continue;
            try found.append(allocator, .{ .collection = name, .path = path.key_ptr.*, .target = target, .records = @intCast(records.integer) });
        }
    }
}

/// Adds the records in one `getBacklinks` answer, without plyr's own posts;
/// returns its cursor.
fn addRecords(allocator: std.mem.Allocator, found: *std.array_hash_map.String(void), collection: []const u8, body: []const u8) !?[]const u8 {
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
        if (std.mem.eql(u8, record.did, moderation_did)) continue;
        try found.put(allocator, try allocator.print("{s}/{s}", .{ record.did, record.rkey }), {});
    }
    // an empty page with a cursor is constellation skipping records that are gone
    return if (answer.records.len == 0) null else answer.cursor;
}

/// The sources summed per collection and app, most first.
pub fn count(allocator: std.mem.Allocator, sources: []const Source) ![]Mention {
    var list: std.ArrayList(Mention) = .empty;
    for (sources) |source| {
        const app = appOf(source.collection, source.path);
        for (list.items) |*mention| {
            if (!source.in(mention.collection, mention.app)) continue;
            mention.count += source.records;
            break;
        } else try list.append(allocator, .{ .collection = source.collection, .app = app, .count = source.records });
    }
    sort(list.items);
    return list.items;
}

fn placesOf(sources: []const Source, collection: []const u8, app: ?[]const u8) usize {
    var places: usize = 0;
    for (sources) |source| {
        if (source.in(collection, app)) places += 1;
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
pub fn ownNamespace(track_collection: []const u8) []const u8 {
    const last = std.mem.findScalarLast(u8, track_collection, '.') orelse return track_collection;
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

test "counts other apps' records per collection across targets, skipping plyr's own and what someone is doing now" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var found: std.ArrayList(Source) = .empty;
    try add(a, &found, "fm.plyr.track", "https://plyr.fm/track/76",
        \\{"links":{"fm.plyr.like":{".subject.uri":{"records":30,"distinct_dids":30}},
        \\"app.bsky.feed.post":{".embed.external.uri":{"records":1,"distinct_dids":1},".embed.media.external.uri":{"records":1,"distinct_dids":1}},
        \\"fm.teal.feed.play":{".originUrl":{"records":8,"distinct_dids":2}},
        \\"fm.teal.actor.status":{".item.originUri":{"records":1,"distinct_dids":1}},
        \\"app.example.room":{".songs[].uri":{"records":0,"distinct_dids":0}},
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
    try std.testing.expectEqual(@as(usize, 2), placesOf(found.items, "app.bsky.feed.post", null));
}

test "a reply that isn't constellation's shape is refused" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var found: std.ArrayList(Source) = .empty;
    try std.testing.expectError(error.ConstellationShape, add(a, &found, "fm.plyr.track", "t", "[]"));
    try std.testing.expectError(error.ConstellationShape, add(a, &found, "fm.plyr.track", "t", "{\"links\":[]}"));
    var records: std.array_hash_map.String(void) = .empty;
    try std.testing.expectError(error.ConstellationShape, addRecords(a, &records, "app.bsky.feed.post", "{\"links\":[]}"));
}

test "a post naming a track in its card and its text is one record" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const post = "app.bsky.feed.post";
    var found: std.array_hash_map.String(void) = .empty;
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

test "small or doubled counts and posts read their records; large ones stay sums" {
    const play = "fm.teal.feed.play";
    try std.testing.expect(refine(.{ .collection = play, .app = "", .count = 1 }, 1));
    try std.testing.expect(refine(.{ .collection = play, .app = "", .count = 11 }, 3));
    try std.testing.expect(!refine(.{ .collection = play, .app = "", .count = 11 }, 1));
    try std.testing.expect(!refine(.{ .collection = play, .app = "", .count = 500 }, 2));
    try std.testing.expect(refine(.{ .collection = post_collection, .app = "", .count = 11 }, 1));
    try std.testing.expect(!refine(.{ .collection = post_collection, .app = "", .count = 500 }, 1));
}

test "a post by plyr's moderation account isn't a mention" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var found: std.array_hash_map.String(void) = .empty;
    // a page of nothing else still says where the next one is
    try std.testing.expectEqualStrings("01", (try addRecords(a, &found, post_collection,
        \\{"records":[{"did":"did:plc:xnk7t5cvnnvzkmbf7wpss527","collection":"app.bsky.feed.post","rkey":"3n5hgssvahi2d"}],"cursor":"01"}
    )).?);
    try std.testing.expectEqual(@as(usize, 0), found.count());
    _ = try addRecords(a, &found, post_collection,
        \\{"records":[{"did":"did:plc:a","collection":"app.bsky.feed.post","rkey":"3n5h3wtgdq226"},
        \\{"did":"did:plc:xnk7t5cvnnvzkmbf7wpss527","collection":"app.bsky.feed.post","rkey":"3n5hgssvahi2e"}],"cursor":null}
    );
    try std.testing.expectEqualStrings("did:plc:a/3n5h3wtgdq226", found.keys()[0]);
    try std.testing.expectEqual(@as(usize, 1), found.count());
}

test "records page newest first, one per record or one per account" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    var refs = [_]Ref{
        .{ .collection = "fm.teal.feed.play", .key = "did:plc:a/3mzckjfrejk21" },
        .{ .collection = "fm.teal.feed.play", .key = "did:plc:b/3mzckjfrejk22" },
        .{ .collection = "fm.teal.alpha.feed.play", .key = "did:plc:a/3mzckjfrejk23" },
    };
    const first = try page(a, &refs, .record, 3, 0, 2);
    try std.testing.expectEqualStrings("at://did:plc:a/fm.teal.alpha.feed.play/3mzckjfrejk23", first.data[0].uri);
    try std.testing.expectEqualStrings("at://did:plc:b/fm.teal.feed.play/3mzckjfrejk22", first.data[1].uri);
    try std.testing.expectEqualStrings("2", first.cursor.?);
    const last = try page(a, &refs, .record, 3, 2, 2);
    try std.testing.expectEqual(@as(usize, 1), last.data.len);
    try std.testing.expectEqual(null, last.cursor);
    const people = try page(a, &refs, .account, 3, 0, 25);
    try std.testing.expectEqual(@as(usize, 2), people.data.len);
    try std.testing.expectEqualStrings("at://did:plc:a/fm.teal.alpha.feed.play/3mzckjfrejk23", people.data[0].uri);
    try std.testing.expectEqual(@as(u64, 2), people.data[0].count);
    try std.testing.expectEqual(@as(usize, 0), (try page(a, &refs, .record, 3, 99, 2)).data.len);
}

test "everything one account did in one app is one row" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const play = "fm.teal.feed.play";
    var refs: std.ArrayList(Ref) = .empty;
    try refs.appendSlice(a, &.{
        // a key that says nothing about when goes last
        .{ .collection = "social.twinkl.actor.profileMusic", .app = "social.twinkl", .key = "did:plc:a/self" },
        .{ .collection = "fm.teal.alpha.feed.play", .app = "fm.teal", .key = "did:plc:a/3mszjkvunu622" },
        .{ .collection = play, .app = "fm.teal", .key = "did:plc:b/3mzckjfrejk2r" },
        .{ .collection = post_collection, .app = "app.bsky", .key = "did:plc:a/3mbjwld44cc2m" },
        // one leaflet post, in both of its collections
        .{ .collection = "pub.leaflet.document", .app = "pub.leaflet", .key = "did:plc:a/3m6iv46k2hs2j" },
        .{ .collection = document_collection, .app = "pub.leaflet", .key = "did:plc:a/3m6iv46k2hs2j" },
    });
    for ("234567abcdefg") |c| try refs.append(a, .{ .collection = play, .app = "fm.teal", .key = try a.print("did:plc:a/3myxqtevm3{c}22", .{c}) });
    const rows = try groupAccounts(a, refs.items);
    const expected = [_]struct { []const u8, []const u8 }{
        .{ "did:plc:b", "fm.teal" }, .{ "did:plc:a", "fm.teal" }, .{ "did:plc:a", "app.bsky" }, .{ "did:plc:a", "pub.leaflet" }, .{ "did:plc:a", "social.twinkl" },
    };
    try std.testing.expectEqual(expected.len, rows.len);
    for (expected, rows) |want, row| {
        try std.testing.expectEqualStrings(want[0], row.did);
        try std.testing.expectEqualStrings(want[1], row.app);
    }
    // both of teal.fm's collections, counted in full and named up to a limit
    try std.testing.expectEqual(@as(usize, 2), rows[1].kinds.len);
    try std.testing.expectEqual(@as(u64, 13), rows[1].kinds[0].count);
    try std.testing.expectEqual(@as(u64, 1), rows[1].kinds[1].count);
    try std.testing.expectEqual(@as(usize, max_named), rows[1].records.len);
    try std.testing.expectEqualStrings("at://did:plc:a/fm.teal.feed.play/3myxqtevm3g22", rows[1].records[0].uri);
    try std.testing.expectEqual(@as(usize, 1), rows[3].records.len);
    try std.testing.expectEqualStrings("at://did:plc:a/site.standard.document/3m6iv46k2hs2j", rows[3].records[0].uri);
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

test "a blog post is counted under the app that wrote it" {
    const pckt = ".content.items[blog.pckt.block.bulletList].content[blog.pckt.block.text].facets[].features[blog.pckt.richtext.facet#link].uri";
    const leaflet = ".content.pages[pub.leaflet.pages.linearDocument].blocks[pub.leaflet.pages.linearDocument#block].block.url";
    try std.testing.expectEqualStrings("blog.pckt", appOf(document_collection, pckt));
    try std.testing.expectEqualStrings("pub.leaflet", appOf(document_collection, leaflet));
    // no type in the path, or a link outside the app's own content
    try std.testing.expectEqualStrings("site.standard", appOf(document_collection, ".content.uri"));
    try std.testing.expectEqualStrings("site.standard", appOf(document_collection, ".links[app.example.link].uri"));
    // borrowed rich text doesn't make a record another app's
    try std.testing.expectEqualStrings("so.sprk", appOf("so.sprk.feed.post", ".facets[].features[app.bsky.richtext.facet#link].uri"));

    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const sources = [_]Source{
        .{ .collection = document_collection, .path = leaflet, .target = "a", .records = 2 },
        .{ .collection = document_collection, .path = pckt, .target = "a", .records = 1 },
        .{ .collection = document_collection, .path = leaflet, .target = "b", .records = 1 },
    };
    const list = try count(arena_state.allocator(), &sources);
    try std.testing.expectEqual(@as(usize, 2), list.len);
    try std.testing.expectEqualStrings("pub.leaflet", list[0].app);
    try std.testing.expectEqual(@as(u64, 3), list[0].count);
    try std.testing.expectEqual(@as(usize, 2), placesOf(&sources, document_collection, "pub.leaflet"));
    try std.testing.expectEqual(@as(usize, 3), placesOf(&sources, document_collection, null));
}

test "a post's page is its blog's address and its path" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    try std.testing.expectEqualStrings("https://a.leaflet.pub/3k", (try pageUrl(a, "https://a.leaflet.pub", "/3k")).?);
    try std.testing.expectEqualStrings("https://a.test/blog/3k", (try pageUrl(a, "https://a.test/blog/", "3k")).?);
    try std.testing.expectEqual(null, try pageUrl(a, "https://a.test", null));
    for ([_][]const u8{ "javascript:alert(1)", "http://a.test", "https://", "https://a.test/ b" }) |site|
        try std.testing.expectEqual(null, try pageUrl(a, site, "/3k"));
}

/// A constellation where one more post links to every target each time it is
/// asked, and a slingshot with one blog post.
const TestIndex = struct {
    io: std.Io,
    listener: std.Io.net.Server,
    connections: std.atomic.Value(u32) = .init(0),
    reads: std.atomic.Value(u32) = .init(0),

    fn serve(self: *TestIndex) void {
        while (true) {
            const stream = self.listener.accept(self.io) catch return;
            defer stream.close(self.io);
            _ = self.connections.fetchAdd(1, .acq_rel);
            self.answer(stream) catch |err| switch (err) {
                error.Canceled => return,
                else => continue,
            };
        }
    }

    fn answer(self: *TestIndex, stream: std.Io.net.Stream) !void {
        var read_buffer: [4096]u8 = undefined;
        var reader = stream.reader(self.io, &read_buffer);
        var write_buffer: [512]u8 = undefined;
        var writer = stream.writer(self.io, &write_buffer);
        while (true) {
            var record: ?[]const u8 = null;
            while (true) {
                const line = reader.interface.takeDelimiterInclusive('\n') catch |err| return switch (err) {
                    error.ReadFailed => reader.err.?,
                    else => |e| e,
                };
                if (std.mem.find(u8, line, "collection=site.standard.document") != null) record =
                    \\{"value":{"title":"a post","site":"at://did:plc:a/site.standard.publication/3p","path":"/3k"}}
                else if (std.mem.find(u8, line, "collection=site.standard.publication") != null) record =
                    \\{"value":{"name":"a blog","url":"https://a.leaflet.pub"}}
                ;
                if (std.mem.eql(u8, line, "\r\n")) break;
            }
            const reads = self.reads.fetchAdd(1, .acq_rel) + 1;
            var body_buffer: [256]u8 = undefined;
            const body = record orelse try std.mem.print(&body_buffer, "{{\"links\":{{\"app.bsky.feed.post\":{{\".embed.external.uri\":{{\"records\":{d}}}}}}}}}", .{reads + 100});
            try writer.interface.print("HTTP/1.1 200 OK\r\nContent-Length: {d}\r\n\r\n{s}", .{ body.len, body });
            try writer.interface.flush();
        }
    }
};

test "reads share a connection, and old counts answer while they are read again" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();

    var address = try std.Io.net.IpAddress.parse("127.0.0.1", 0);
    var index: TestIndex = .{ .io = io, .listener = try address.listen(io, .{ .reuse_address = true }) };
    defer index.listener.deinit(io);
    var serving = try io.concurrent(TestIndex.serve, .{&index});
    defer serving.cancel(io);
    var mentions: Mentions = .init(std.heap.smp_allocator, io);
    defer mentions.deinit();
    mentions.url = try arena.print("http://127.0.0.1:{d}", .{index.listener.socket.address.getPort()});

    var track: track_domain.Track = undefined;
    track.record.uri = "at://did:plc:a/fm.plyr.track/3k";
    track.id = "3k";
    track.legacy_id = 76;
    const first = try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person);
    try std.testing.expectEqualStrings("[{\"collection\":\"app.bsky.feed.post\",\"app\":\"app.bsky\",\"count\":515}]", first);
    try std.testing.expectEqualStrings(first, try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person));
    try std.testing.expectEqual(@as(u32, 5), index.reads.load(.acquire));
    try std.testing.expectEqual(@as(u32, 1), index.connections.load(.acquire));

    // a few minutes later
    const now = std.Io.Clock.real.now(io).toSeconds();
    mentions.summaries.put(track.record.uri, first, now - 1, now);
    mentions.sources.forget(track.record.uri);
    for (0..3) |_| try std.testing.expectEqualStrings(first, try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person));
    for (0..200) |_| {
        if (!std.mem.eql(u8, first, try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person))) break;
        try io.sleep(.fromMilliseconds(10), .awake);
    }
    try std.testing.expectEqualStrings("[{\"collection\":\"app.bsky.feed.post\",\"app\":\"app.bsky\",\"count\":540}]", try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person));
    try std.testing.expectEqual(@as(u32, 10), index.reads.load(.acquire));
    try std.testing.expectEqual(@as(u32, 1), index.connections.load(.acquire));
    while (mentions.in_flight.load(.acquire) != 0) try io.sleep(.fromMilliseconds(1), .awake);

    // a crawler never causes a read, whatever is kept
    var unseen = track;
    unseen.record.uri = "at://did:plc:a/fm.plyr.track/3m";
    const current = try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person);
    mentions.summaries.put(track.record.uri, current, now - aside_seconds - 1, now);
    try std.testing.expectEqualStrings(current, try forTrack(&mentions, arena, io, "fm.plyr.track", track, .crawler));
    try std.testing.expectEqualStrings("[]", try forTrack(&mentions, arena, io, "fm.plyr.track", unseen, .crawler));
    try std.testing.expectEqual(@as(u32, 10), index.reads.load(.acquire));
    // and leaves nothing behind for the person who comes next
    try std.testing.expectEqual(null, try mentions.summaries.getStale(arena, unseen.record.uri, now, stale_seconds));

    // counts from longer ago are read again before they answer
    mentions.sources.forget(track.record.uri);
    try std.testing.expectEqualStrings("[{\"collection\":\"app.bsky.feed.post\",\"app\":\"app.bsky\",\"count\":565}]", try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person));
    try std.testing.expectEqual(@as(u32, 15), index.reads.load(.acquire));

    // when constellation is gone, the old counts stay
    const last = try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person);
    mentions.url = "http://127.0.0.1:1";
    mentions.summaries.put(track.record.uri, last, now - 1, now);
    mentions.sources.forget(track.record.uri);
    try std.testing.expectEqual(null, try read(&mentions, arena, .of("fm.plyr.track", track), now, .counts));
    mentions.summaries.put(track.record.uri, last, now - aside_seconds - 1, now);
    try std.testing.expectEqualStrings(last, try forTrack(&mentions, arena, io, "fm.plyr.track", track, .person));
    try std.testing.expectEqualStrings(last, (try mentions.summaries.getStale(arena, track.record.uri, now, stale_seconds)).?.text);
}

test "a blog post's title and page are read once" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();

    var address = try std.Io.net.IpAddress.parse("127.0.0.1", 0);
    var index: TestIndex = .{ .io = io, .listener = try address.listen(io, .{ .reuse_address = true }) };
    defer index.listener.deinit(io);
    var serving = try io.concurrent(TestIndex.serve, .{&index});
    defer serving.cancel(io);
    var mentions: Mentions = .init(std.heap.smp_allocator, io);
    defer mentions.deinit();
    mentions.records_url = try arena.print("http://127.0.0.1:{d}", .{index.listener.socket.address.getPort()});

    for (0..2) |_| {
        const document = try documentOf(&mentions, arena, "at://did:plc:a/site.standard.document/3k", 0);
        try std.testing.expectEqualStrings("a post", document.title.?);
        try std.testing.expectEqualStrings("https://a.leaflet.pub/3k", document.url.?);
    }
    try std.testing.expectEqual(@as(u32, 2), index.reads.load(.acquire));
    // a record that isn't there leaves the row without a title
    try std.testing.expectEqual(null, (try documentOf(&mentions, arena, "at://did:plc:a/x.y.z/3k", 0)).title);
}
