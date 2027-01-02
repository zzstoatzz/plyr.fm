//! Finds shares: records in any app that link to a track here.
//!
//! The network's whole stream, on a thread and checkpoint of its own. Nearly
//! all of it is not for us, so each event gets a look that allocates nothing,
//! and only a hit costs anything: one proof from its author's PDS and one
//! write. Nothing here holds up plyr's own records: a share that can't be
//! proven is let go, and a database that is away is waited for.
//!
//! Every copy of the ingester reads every event and writes the same rows.

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");
const runner = @import("stream_runner.zig");
const cached_keys = @import("cached_signing_key_resolver.zig");
const cursor_module = @import("relay_cursor.zig");
const postgres_cursor = @import("postgres_relay_cursor.zig");
const pds_source = @import("zat_pds_repository_source.zig");
const zat_keys = @import("zat_signing_key_resolver.zig");
const verifier = @import("../projection/record_proof_verifier.zig");
const shared_record = @import("../share/shared_record.zig");
const share_store = @import("../share/postgres_store.zig");
const RecordProver = @import("record_prover.zig").RecordProver;
const FeedLag = @import("feed_lag.zig").FeedLag;

const log = std.log.scoped(.shares);

pub const cursor_source = "jetstream:shares";
const user_agent = "plyr.fm-zig-ingester/0.1 (+https://plyr.fm)";
/// The network is never this quiet; a host that is has stopped.
const idle_timeout_ms = 30 * 1000;
const proof_attempts = 3;
const retry_ms = 2 * 1000;

pub fn spawnBeside(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, hosts: []const u8, track_collection: []const u8, lag: *FeedLag) !void {
    const parsed = try runner.parseHosts(allocator, hosts);
    lag.start(try runner.nowMicros(io));
    const thread = try std.Thread.spawn(.{}, follow, .{ io, allocator, pool, parsed, track_collection, lag });
    thread.detach();
}

fn follow(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, hosts: []const []const u8, track_collection: []const u8, lag: *FeedLag) void {
    while (true) {
        listen(io, allocator, pool, hosts, track_collection, lag) catch |err| log.err("feed stopped: {}; starting again", .{err});
        io.sleep(.fromMilliseconds(retry_ms), .awake) catch return;
    }
}

fn listen(io: std.Io, allocator: std.mem.Allocator, pool: *pg.Pool, hosts: []const []const u8, track_collection: []const u8, lag: *FeedLag) !void {
    var identity = zat.DidResolver.init(io, allocator);
    defer identity.deinit();
    identity.transport.user_agent = user_agent;
    var transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent);
    defer transport.deinit();
    var key_upstream: zat_keys.ZatSigningKeyResolver = .{ .resolver = &identity };
    var key_cache = cached_keys.CachedSigningKeyResolver.init(allocator, io, 256, key_upstream.port());
    defer key_cache.deinit();
    var repositories: pds_source.ZatPdsRepositorySource = .{ .io = io, .identity_resolver = &identity, .transport = &transport };

    const now_us = try runner.nowMicros(io);
    var cursors: postgres_cursor.PostgresRelayCursor = .{ .pool = pool };
    var checkpoint = try cursor_module.Checkpoint.init(cursors.store(), cursor_source, now_us);
    // after the checkpoint: a share another copy keeps between the two is in both
    var known = try share_store.Known.load(allocator, pool);
    defer known.deinit(allocator);

    var handler: Handler = .{
        .allocator = allocator,
        .io = io,
        .track_collection = track_collection,
        .prover = .{ .keys = key_cache.port(), .proofs = repositories.recordProofs() },
        .store = .{ .pool = pool },
        .known = &known,
        .checkpoint = &checkpoint,
        .lag = lag,
    };
    var client = zat.JetstreamClient.init(io, allocator, .{
        .hosts = hosts,
        .cursor = checkpoint.persisted orelse now_us - runner.initial_lookback_us,
        .idle_timeout_ms = idle_timeout_ms,
    });
    defer client.deinit();
    try client.subscribe(&handler);
}

const Handler = struct {
    allocator: std.mem.Allocator,
    io: std.Io,
    track_collection: []const u8,
    prover: RecordProver,
    store: share_store.Store,
    known: *share_store.Known,
    checkpoint: *cursor_module.Checkpoint,
    lag: *FeedLag,
    retry_ms: i64 = retry_ms,

    pub fn onConnect(_: *Handler, host: []const u8) void {
        log.info("connected to {s}", .{host});
    }

    pub fn onError(_: *Handler, err: anyerror) void {
        log.warn("lost the connection: {}", .{err});
    }

    pub fn onEvent(self: *Handler, event: zat.JetstreamEvent) void {
        const now_us = runner.nowMicros(self.io) catch return;
        self.lag.observe(event, now_us);
        while (true) {
            self.process(event, now_us) catch |err| switch (err) {
                // the database is away. What comes after waits too, and the lag shows it
                error.Unavailable => {
                    self.pause();
                    continue;
                },
                else => log.err("event at time_us {d} let go: {}", .{ event.timeUs(), err }),
            };
            break;
        }
        // one not saved is read again after a restart, which changes nothing
        self.checkpoint.accept(event.timeUs(), now_us) catch |err| log.warn("checkpoint not saved: {}", .{err});
    }

    fn process(self: *Handler, event: zat.JetstreamEvent, now_us: i64) !void {
        switch (event) {
            .commit => |commit| {
                if (commit.operation == .delete) {
                    var buffer: [2048]u8 = undefined;
                    const uri = recordUri(&buffer, commit) orelse return;
                    return if (self.known.has(uri)) self.store.remove(uri);
                }
                if (!shared_record.eligible(self.track_collection, commit.did, commit.collection)) return;
                const links = if (commit.record) |record| shared_record.mayLink(self.track_collection, record) else false;
                if (!links) {
                    // an edit can take the link out
                    if (commit.operation != .update) return;
                    var buffer: [2048]u8 = undefined;
                    if (!self.known.has(recordUri(&buffer, commit) orelse return)) return;
                }
                try self.keep(commit, now_us);
            },
            .account => |account| if (self.known.has(account.did)) {
                if (!account.active and account.status == .deleted) return self.store.removeAuthor(account.did);
                try self.store.setAvailable(account.did, account.active);
            },
            .identity => {},
        }
    }

    fn keep(self: *Handler, commit: zat.jetstream.CommitEvent, now_us: i64) !void {
        if (zat.Did.parse(commit.did) == null or zat.Rkey.parse(commit.rkey) == null) return;
        var arena_state = std.heap.ArenaAllocator.init(self.allocator);
        defer arena_state.deinit();
        const arena = arena_state.allocator();
        const uri = try arena.print("at://{s}/{s}/{s}", .{ commit.did, commit.collection, commit.rkey });
        if (zat.AtUri.parse(uri) == null) return;
        const state = self.prove(arena, commit) catch |err| {
            log.warn("{s} not proven: {}", .{ uri, err });
            return;
        };
        const record = state.record orelse return self.store.remove(uri);
        const share = try shared_record.read(arena, self.track_collection, commit.collection, record.value) orelse
            return if (self.known.has(uri)) self.store.remove(uri);
        const created = share.created_at orelse shared_record.Written{
            .text = try arena.dupe(u8, &zat.Datetime.fromMicros(now_us).toString()),
            .micros = now_us,
        };
        // before the write: a delete right after it has to be noticed
        try self.known.add(self.allocator, uri, commit.did);
        try self.store.save(.{
            .record_uri = uri,
            .record_cid = try record.cid.toString(arena),
            .owner_did = commit.did,
            .subject_uris = share.subject_uris,
            .legacy_ids = share.legacy_ids,
            .app = share.app,
            .text = share.text,
            .url = if (share.page) |page| try self.pageUrl(arena, page) else null,
            .created_at = created.text,
            .sort_at_us = @min(created.micros, now_us),
        });
        log.info("{s} links to {d} tracks", .{ uri, share.subject_uris.len + share.legacy_ids.len });
    }

    fn prove(self: *Handler, arena: std.mem.Allocator, commit: zat.jetstream.CommitEvent) !verifier.RecordState {
        var attempt: usize = 1;
        while (true) : (attempt += 1) {
            return self.prover.prove(arena, commit.did, commit.collection, commit.rkey) catch |err| switch (err) {
                error.OutOfMemory => return err,
                else => {
                    if (attempt == proof_attempts) return err;
                    self.pause();
                    continue;
                },
            };
        }
    }

    /// A blog post names its blog by address, or by the record that has it.
    fn pageUrl(self: *Handler, arena: std.mem.Allocator, page: shared_record.Page) !?[]const u8 {
        const blog = zat.AtUri.parse(page.site) orelse return shared_record.pageUrl(arena, page.site, page.path);
        const state = self.prover.prove(arena, blog.authority(), blog.collection() orelse return null, blog.rkey() orelse return null) catch return null;
        const record = state.record orelse return null;
        return shared_record.pageUrl(arena, record.value.getString("url") orelse return null, page.path);
    }

    fn pause(self: *Handler) void {
        self.io.sleep(.fromMilliseconds(self.retry_ms), .awake) catch {};
    }
};

fn recordUri(buffer: []u8, commit: zat.jetstream.CommitEvent) ?[]const u8 {
    return std.mem.print(buffer, "at://{s}/{s}/{s}", .{ commit.did, commit.collection, commit.rkey }) catch null;
}

// --- tests -----------------------------------------------------------------

/// Everyone's servers at once: what each record says now, or that it can't be had.
const FakeNetwork = struct {
    keypair: zat.Keypair,
    public_key: [33]u8,
    records: std.StringHashMapUnmanaged(zat.cbor.Value) = .empty,
    down: bool = false,
    fetches: usize = 0,

    fn prover(self: *FakeNetwork) RecordProver {
        return .{ .keys = .{ .context = self, .resolve_fn = resolve }, .proofs = .{ .context = self, .fetch_fn = fetch } };
    }

    fn resolve(context: *anyopaque, a: std.mem.Allocator, _: []const u8, _: bool) @import("signing_key.zig").Error!@import("signing_key.zig").Key {
        const self: *FakeNetwork = @ptrCast(@alignCast(context));
        return .{ .key_type = .p256, .raw = try a.dupe(u8, &self.public_key) };
    }

    fn fetch(context: *anyopaque, a: std.mem.Allocator, did: []const u8, collection: []const u8, rkey: []const u8) @import("repository_source.zig").Error!?[]const u8 {
        const self: *FakeNetwork = @ptrCast(@alignCast(context));
        self.fetches += 1;
        if (self.down) return error.RepositoryUnavailable;
        return self.proof(a, did, collection, rkey) catch error.RepositoryUnavailable;
    }

    fn proof(self: *FakeNetwork, a: std.mem.Allocator, did: []const u8, collection: []const u8, rkey: []const u8) ![]const u8 {
        var tree = zat.mst.Mst.init(a);
        var blocks: std.ArrayList(zat.car.Block) = .empty;
        const other = try zat.cbor.encodeAlloc(a, .{ .text = "something else in the repo" });
        try tree.put("com.example.other/self", try zat.Cid.forDagCbor(a, other));
        if (self.records.get(try a.print("at://{s}/{s}/{s}", .{ did, collection, rkey }))) |value| {
            const record = try zat.cbor.encodeAlloc(a, value);
            const cid = try zat.Cid.forDagCbor(a, record);
            try tree.put(try a.print("{s}/{s}", .{ collection, rkey }), cid);
            try blocks.append(a, .{ .cid_raw = cid.raw, .data = record });
        }
        const rev = zat.Tid.fromTimestamp(1_000, 1).str();
        const signed = try zat.signCommit(a, .{ .did = did, .rev = &rev, .data = try tree.rootCid() }, &self.keypair);
        try blocks.append(a, .{ .cid_raw = signed.cid.raw, .data = signed.bytes });
        try tree.collectBlocks(&blocks);
        return zat.car.writeAlloc(a, .{ .roots = &.{signed.cid}, .blocks = blocks.items });
    }
};

const TestFeed = struct {
    a: std.mem.Allocator,
    pool: *pg.Pool,
    network: *FakeNetwork,
    handler: *Handler,
    time_us: i64 = 1_798_876_800_000_000,

    /// The author's server now has `json` there, and the stream says so.
    fn write(self: *TestFeed, operation: zat.jetstream.CommitAction, did: []const u8, collection: []const u8, rkey: []const u8, json: []const u8) !void {
        const uri = try self.a.print("at://{s}/{s}/{s}", .{ did, collection, rkey });
        const record = try std.json.parseFromSliceLeaky(std.json.Value, self.a, json, .{});
        if (operation == .delete) _ = self.network.records.remove(uri) else try self.network.records.put(self.a, uri, try shared_record.toCbor(self.a, record));
        self.bring(operation, did, collection, rkey, record);
    }

    fn bring(self: *TestFeed, operation: zat.jetstream.CommitAction, did: []const u8, collection: []const u8, rkey: []const u8, record: ?std.json.Value) void {
        self.time_us += 1;
        self.handler.onEvent(.{ .commit = .{
            .did = did,
            .time_us = self.time_us,
            .operation = operation,
            .collection = collection,
            .rkey = rkey,
            .record = record,
        } });
    }

    fn account(self: *TestFeed, did: []const u8, active: bool, status: ?zat.jetstream.AccountStatus) void {
        self.time_us += 1;
        self.handler.onEvent(.{ .account = .{ .did = did, .time_us = self.time_us, .active = active, .status = status } });
    }

    /// Who would be told, as `recipient<record key` in order.
    fn expectTold(self: *TestFeed, expected: []const u8) !void {
        var row = (try self.pool.row(
            \\SELECT COALESCE(string_agg(split_part(recipient_did, ':', 3) || '<' || split_part(uri, '/', 5), ' ' ORDER BY recipient_did, uri), '')
            \\FROM plyr_index.notifications WHERE reason = 'share'
        , .{})).?;
        defer row.deinit() catch {};
        try std.testing.expectEqualStrings(expected, try row.get([]const u8, 0));
    }
};

test "PostgreSQL share feed: links come, change and go with their records, replays and restarts change nothing" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const lock = @import("../testing/postgres_lock.zig");
    lock.lock(io);
    defer lock.unlock(io);
    var pool = try pg.Pool.initUri(io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 2 });
    defer pool.deinit();
    {
        var row = (try pool.row("SELECT current_database()", .{})).?;
        defer row.deinit() catch {};
        if (!std.mem.eql(u8, try row.get([]const u8, 0), "zig_test")) return error.UnsafeTestDatabase;
    }
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.relay_cursors (source text PRIMARY KEY, seq bigint NOT NULL, updated_at_us bigint NOT NULL)", .{});
    try @import("../projection/postgres_track_store.zig").createTestTable(pool);
    try @import("../projection/postgres_like_store.zig").createTestTable(pool);
    try @import("../projection/postgres_comment_store.zig").createTestTable(pool);
    _ = try pool.exec(@embedFile("migration_0099_notifications"), .{});
    try share_store.createTestTables(pool);
    _ = try pool.exec("INSERT INTO plyr_index.legacy_track_links VALUES (7, 'at://did:plc:old/fm.plyr.track/seven')", .{});

    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    const keypair = try zat.Keypair.fromSecretKey(.p256, @as([32]u8, @splat(23)));
    var network: FakeNetwork = .{ .keypair = keypair, .public_key = try keypair.publicKey() };
    var cursors: postgres_cursor.PostgresRelayCursor = .{ .pool = pool };
    var checkpoint = try cursor_module.Checkpoint.init(cursors.store(), cursor_source, 0);
    checkpoint.flush_interval_us = 0;
    var known = try share_store.Known.load(allocator, pool);
    defer known.deinit(allocator);
    var lag: FeedLag = .{};
    var handler: Handler = .{
        .allocator = allocator,
        .io = io,
        .track_collection = "fm.plyr.track",
        .prover = network.prover(),
        .store = .{ .pool = pool },
        .known = &known,
        .checkpoint = &checkpoint,
        .lag = &lag,
        .retry_ms = 0,
    };
    var feed: TestFeed = .{ .a = arena.allocator(), .pool = pool, .network = &network, .handler = &handler };
    const post = "app.bsky.feed.post";
    const both =
        \\{"text":"two songs","createdAt":"2027-01-01T00:00:00Z","links":["at://did:plc:ana/fm.plyr.track/a","at://did:plc:bo/fm.plyr.track/b","https://plyr.fm/track/7"]}
    ;

    // most of the network: no fetch, no rows
    try feed.write(.create, "did:plc:fan", post, "none", "{\"text\":\"hello\"}");
    try feed.write(.delete, "did:plc:fan", post, "none", "{}");
    try feed.write(.create, "did:plc:fan", "fm.teal.alpha.feed.play", "play", both);
    try std.testing.expectEqual(@as(usize, 0), network.fetches);

    // each artist hears about it, by number too, and nobody about their own
    try feed.write(.create, "did:plc:fan", post, "one", both);
    try feed.expectTold("ana<one bo<one old<one");
    try feed.write(.create, "did:plc:ana", post, "mine", both);
    try feed.expectTold("ana<one bo<mine bo<one old<mine old<one");
    try feed.write(.delete, "did:plc:ana", post, "mine", "{}");

    // the same event again, as a restart brings it
    try feed.write(.create, "did:plc:fan", post, "one", both);
    try feed.expectTold("ana<one bo<one old<one");

    // an edit drops one and keeps its place; the next has none left
    try feed.write(.update, "did:plc:fan", post, "one", "{\"text\":\"one song\",\"createdAt\":\"2027-01-01T09:00:00Z\",\"links\":[\"at://did:plc:bo/fm.plyr.track/b\"]}");
    try feed.expectTold("bo<one");
    {
        var row = (try pool.row("SELECT text, sort_at_us FROM plyr_index.share_records", .{})).?;
        defer row.deinit() catch {};
        try std.testing.expectEqualStrings("one song", try row.get([]const u8, 0));
        try std.testing.expectEqual(@as(i64, 1_798_761_600_000_000), try row.get(i64, 1));
    }
    try feed.write(.update, "did:plc:fan", post, "one", "{\"text\":\"never mind\"}");
    try feed.expectTold("");

    // a server that is down costs this share and nothing after it
    network.down = true;
    try feed.write(.create, "did:plc:fan", post, "lost", both);
    network.down = false;
    try feed.write(.create, "did:plc:fan", post, "two", both);
    try feed.expectTold("ana<two bo<two old<two");

    // the stream brings a post that is already gone
    feed.bring(.create, "did:plc:fan", post, "ghost", try std.json.parseFromSliceLeaky(std.json.Value, arena.allocator(), both, .{}));
    try feed.expectTold("ana<two bo<two old<two");

    // a restart still knows what it keeps
    var again = try share_store.Known.load(allocator, pool);
    defer again.deinit(allocator);
    handler.known = &again;
    feed.account("did:plc:fan", false, .deactivated);
    try feed.expectTold("");
    feed.account("did:plc:fan", true, null);
    try feed.expectTold("ana<two bo<two old<two");

    // a blog post's page, from the record its blog is
    try network.records.put(arena.allocator(), "at://did:plc:fan/site.standard.publication/blog", .{ .map = &.{.{ .key = "url", .value = .{ .text = "https://fan.example" } }} });
    try feed.write(.create, "did:plc:fan", "site.standard.document", "three",
        \\{"title":"songs","site":"at://did:plc:fan/site.standard.publication/blog","path":"/songs","content":{"$type":"blog.pckt.content","link":"https://plyr.fm/track/7"}}
    );
    {
        var row = (try pool.row("SELECT app, text, url FROM plyr_index.share_records WHERE app <> 'app.bsky'", .{})).?;
        defer row.deinit() catch {};
        try std.testing.expectEqualStrings("blog.pckt", try row.get([]const u8, 0));
        try std.testing.expectEqualStrings("songs", try row.get([]const u8, 1));
        try std.testing.expectEqualStrings("https://fan.example/songs", try row.get([]const u8, 2));
    }

    try feed.write(.delete, "did:plc:fan", post, "two", "{}");
    try feed.expectTold("old<three");
    feed.account("did:plc:fan", false, .deleted);
    try feed.expectTold("");
    try std.testing.expectEqual(@as(?i64, feed.time_us), checkpoint.persisted);
}
