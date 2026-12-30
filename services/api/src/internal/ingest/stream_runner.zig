//! Jetstream-to-projection ingestion role.
//!
//! The ingester listens to two feeds at once, each a list of jetstream hosts
//! tried in order, filtered to plyr's collections. Whichever delivers an event
//! first gets it projected, so one slow host doesn't hold anything up. An
//! event is only a hint: what is projected is the record's state proven by
//! its own PDS, which makes the other feed's copy, or an older event arriving
//! late, change nothing. A repository seen for the first time is bootstrapped
//! once from its PDS (a verified snapshot), which also establishes account
//! availability.
//!
//! Each feed has its own checkpoint, a jetstream `time_us`, which is portable
//! across hosts. It moves only over events that feed delivered and that are
//! projected, so an event only one feed carried is never skipped. On a
//! projection failure the process exits and its supervisor resumes both.

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");
const cached_keys = @import("cached_signing_key_resolver.zig");
const cursor_module = @import("relay_cursor.zig");
const postgres_cursor = @import("postgres_relay_cursor.zig");
const projector_module = @import("projector.zig");
const repository_source = @import("repository_source.zig");
const pds_source = @import("zat_pds_repository_source.zig");
const zat_keys = @import("zat_signing_key_resolver.zig");
const watched_module = @import("watched_repositories.zig");
const commit_store = @import("../projection/postgres_verified_commit_store.zig");
const snapshot_store = @import("../projection/postgres_verified_snapshot_store.zig");
const account_schedule = @import("../account/postgres_check_schedule.zig");
const record_proof_verifier = @import("../projection/record_proof_verifier.zig");
const record_apply = @import("record_apply.zig");
const access_copy = @import("access_copy.zig");
const access_index = @import("../space/access_index.zig");
const FeedLag = @import("feed_lag.zig").FeedLag;
const happenedAt = @import("feed_lag.zig").happenedAt;
const ProvenRecords = @import("proven_records.zig").ProvenRecords;

const log = std.log.scoped(.ingester);

/// Each feed's checkpoint name in plyr_index.relay_cursors; its value is a time_us.
pub const cursor_sources = [_][]const u8{ "jetstream", "jetstream:second" };
/// With no checkpoint yet, start this far back (the deploy's catalog
/// reconciliation covers anything older).
const initial_lookback_us: i64 = 10 * std.time.us_per_min;

pub const Collections = struct {
    list: []const u8,
    track: []const u8,
    profile: []const u8,
    like: []const u8,
    comment: []const u8,

    fn contains(self: Collections, collection: []const u8) bool {
        return std.mem.eql(u8, collection, self.list) or
            std.mem.eql(u8, collection, self.track) or
            std.mem.eql(u8, collection, self.profile) or
            std.mem.eql(u8, collection, self.like) or
            std.mem.eql(u8, collection, self.comment);
    }
};

/// One feed's comma-separated hosts, and where its lag is reported.
pub const Feed = struct { hosts: []const u8, lag: *FeedLag };

/// What every feed's thread needs.
const Shared = struct {
    io: std.Io,
    allocator: std.mem.Allocator,
    pool: *pg.Pool,
    collections: Collections,
    /// copied for space access checks (space/access_index.zig)
    access: access_copy.RefreshConfig,
    watched: *watched_module.WatchedRepositories,
    proven: *ProvenRecords,
};

pub fn run(
    io: std.Io,
    allocator: std.mem.Allocator,
    pool: *pg.Pool,
    feeds: []const Feed,
    collections: Collections,
    access: access_copy.RefreshConfig,
) !void {
    if (feeds.len == 0 or feeds.len > cursor_sources.len) return error.InvalidStreamHosts;
    var hosts: [cursor_sources.len][]const []const u8 = undefined;
    for (feeds, 0..) |feed, i| hosts[i] = try parseHosts(allocator, feed.hosts);
    var watched = try watched_module.WatchedRepositories.load(allocator, io, pool);
    defer watched.deinit();
    var proven = ProvenRecords.init(allocator, io);
    defer proven.deinit();
    const shared: Shared = .{
        .io = io,
        .allocator = allocator,
        .pool = pool,
        .collections = collections,
        .access = access,
        .watched = &watched,
        .proven = &proven,
    };

    var cursor_adapter: postgres_cursor.PostgresRelayCursor = .{ .pool = pool };
    const start_us = try nowMicros(io);
    var checkpoints: [cursor_sources.len]cursor_module.Checkpoint = undefined;
    for (feeds, 0..) |feed, i| {
        checkpoints[i] = try cursor_module.Checkpoint.init(cursor_adapter.store(), cursor_sources[i], start_us);
        feed.lag.start(start_us);
    }
    access_copy.spawnRefresh(io, allocator, pool, access);
    // a feed never returns, so neither does this while the others run
    for (1..feeds.len) |i| {
        const cursor = startCursor(checkpoints[i].persisted, checkpoints[0].persisted, start_us);
        const thread = try std.Thread.spawn(.{}, followOrExit, .{ shared, hosts[i], cursor, &checkpoints[i], feeds[i].lag });
        thread.detach();
    }
    followOrExit(shared, hosts[0], startCursor(checkpoints[0].persisted, null, start_us), &checkpoints[0], feeds[0].lag);
}

/// A feed resumes where it stopped. A new one starts before the first feed's
/// checkpoint, because what that feed is late with is what the new one is for.
fn startCursor(own: ?i64, first: ?i64, now_us: i64) i64 {
    return own orelse @max(0, @min(first orelse now_us, now_us) - initial_lookback_us);
}

/// A process with a feed missing would look healthy, so it stops instead and
/// its supervisor starts both.
fn followOrExit(
    shared: Shared,
    hosts: []const []const u8,
    cursor: i64,
    checkpoint: *cursor_module.Checkpoint,
    lag: *FeedLag,
) void {
    follow(shared, hosts, cursor, checkpoint, lag) catch |err|
        log.err("feed {s} stopped: {}; exiting to resume from the checkpoints", .{ checkpoint.source, err });
    std.process.exit(1);
}

fn follow(
    shared: Shared,
    hosts: []const []const u8,
    cursor: i64,
    checkpoint: *cursor_module.Checkpoint,
    lag: *FeedLag,
) !void {
    const io = shared.io;
    const allocator = shared.allocator;
    const pool = shared.pool;
    const collections = shared.collections;
    const access = shared.access;
    var identity = zat.DidResolver.init(io, allocator);
    defer identity.deinit();
    identity.transport.user_agent = "plyr.fm-zig-ingester/0.1 (+https://plyr.fm)";
    var repository_transport = zat.HttpTransport.initWithUserAgent(
        io,
        allocator,
        "plyr.fm-zig-ingester/0.1 (+https://plyr.fm)",
    );
    defer repository_transport.deinit();
    var key_upstream: zat_keys.ZatSigningKeyResolver = .{ .resolver = &identity };
    var key_cache = cached_keys.CachedSigningKeyResolver.init(allocator, io, 1024, key_upstream.port());
    defer key_cache.deinit();
    const projected = [_][]const u8{ collections.list, collections.track, collections.profile, collections.like, collections.comment };
    var wanted_list: std.ArrayList([]const u8) = .empty;
    defer wanted_list.deinit(allocator);
    try wanted_list.appendSlice(allocator, &projected);
    try wanted_list.appendSlice(allocator, access.collections);
    const wanted = wanted_list.items;
    var repositories: pds_source.ZatPdsRepositorySource = .{
        .io = io,
        .identity_resolver = &identity,
        .transport = &repository_transport,
        .collections = &projected,
    };
    var commits: commit_store.PostgresVerifiedCommitStore = .{ .pool = pool };
    var snapshots: snapshot_store.PostgresVerifiedSnapshotStore = .{ .pool = pool };
    var status_checks: account_schedule.PostgresCheckSchedule = .{ .pool = pool };

    var handler: Handler = .{
        .allocator = allocator,
        .io = io,
        .pool = pool,
        .projector = .{
            .heads = commits.reader(),
            .commits = commits.store(),
            .snapshots = snapshots.store(),
            .keys = key_cache.port(),
            .repositories = repositories.port(),
            .list_collection = collections.list,
            .track_collection = collections.track,
            .profile_collection = collections.profile,
            .like_collection = collections.like,
            .comment_collection = collections.comment,
        },
        .collections = collections,
        .access = .{ .pool = pool, .collections = access.collections },
        .key_cache = &key_cache,
        .proofs = repositories.recordProofs(),
        .watched = shared.watched,
        .proven = shared.proven,
        .checkpoint = checkpoint,
        .lag = lag,
        .account_checks = status_checks.port(),
    };
    var client = zat.JetstreamClient.init(io, allocator, .{
        .hosts = hosts,
        .wanted_collections = wanted,
        .cursor = cursor,
    });
    defer client.deinit();
    log.info("feed {s} starting from {s} at time_us {d} for {d} watched repositories", .{
        checkpoint.source,
        hosts[0],
        cursor,
        shared.watched.count(),
    });
    try client.subscribe(&handler);
}

const Handler = struct {
    allocator: std.mem.Allocator,
    io: std.Io,
    pool: *pg.Pool,
    projector: projector_module.Projector,
    collections: Collections,
    access: access_index.PostgresAccessIndex,
    key_cache: *cached_keys.CachedSigningKeyResolver,
    proofs: repository_source.RecordProofs,
    watched: *watched_module.WatchedRepositories,
    proven: *ProvenRecords,
    checkpoint: *cursor_module.Checkpoint,
    lag: *FeedLag,
    account_checks: @import("../account/check_schedule.zig").Schedule,

    pub fn onEvent(self: *Handler, event: zat.JetstreamEvent) void {
        self.process(event) catch |err| {
            log.err("jetstream event at time_us {d} was not projected: {}; exiting to resume from the checkpoint", .{
                event.timeUs(),
                err,
            });
            std.process.exit(1);
        };
    }

    pub fn onConnect(self: *Handler, host: []const u8) void {
        log.info("feed {s} connected to {s}", .{ self.checkpoint.source, host });
    }

    pub fn onError(self: *Handler, err: anyerror) void {
        log.warn("feed {s} lost its connection: {}", .{ self.checkpoint.source, err });
    }

    fn process(self: *Handler, event: zat.JetstreamEvent) !void {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const indexed_at_us = try nowMicros(self.io);
        self.lag.observe(event, indexed_at_us);
        switch (event) {
            // The event is a hint: what gets projected is the record's state
            // proven by the repo's own PDS at a signed commit.
            .commit => |commit| if (self.proven.covers(commit)) {
                log.debug("{s}/{s}/{s} was already current when feed {s} brought it", .{
                    commit.did, commit.collection, commit.rkey, self.checkpoint.source,
                });
            } else if (self.access.covers(commit.collection)) {
                try self.copyAccess(arena.allocator(), commit, indexed_at_us);
            } else if (self.collections.contains(commit.collection)) {
                if (self.watched.contains(commit.did))
                    try self.verifyLive(arena.allocator(), commit, indexed_at_us)
                else
                    try self.bootstrap(arena.allocator(), commit.did, indexed_at_us);
            },
            .identity => |identity| self.key_cache.evict(identity.did),
            // A low-latency hint only: a separately supervised worker checks
            // the account's current DID document and PDS.
            .account => |account| if (self.watched.contains(account.did))
                self.account_checks.hint(account.did, indexed_at_us) catch |err|
                    log.warn("account status hint for {s} was not recorded: {}", .{ account.did, err }),
        }
        try self.checkpoint.accept(event.timeUs(), indexed_at_us);
    }

    fn bootstrap(self: *Handler, allocator: std.mem.Allocator, did: []const u8, indexed_at_us: i64) !void {
        const outcome = try self.projector.repair(allocator, did, indexed_at_us);
        switch (outcome) {
            // The snapshot was fetched after the event, so it already holds it.
            .applied, .idempotent, .stale => try self.watched.add(did),
            // Nothing unverified is projected; the next event retries.
            else => log.warn("bootstrap snapshot for {s} was not applied: {s}", .{ did, @tagName(outcome) }),
        }
    }

    /// Fetch and verify the touched record's `sync.getRecord` proof, then
    /// project that proven state. When no proof can be had, the repository
    /// leaves the watched set so its next event repairs it from a verified
    /// snapshot instead.
    fn verifyLive(
        self: *Handler,
        arena: std.mem.Allocator,
        commit: zat.jetstream.CommitEvent,
        indexed_at_us: i64,
    ) !void {
        if (zat.Rkey.parse(commit.rkey) == null) return;
        const started = std.Io.Timestamp.now(self.io, .awake).nanoseconds;
        const path = try arena.print("{s}/{s}", .{ commit.collection, commit.rkey });
        const proof = self.proofs.fetch(arena, commit.did, commit.collection, commit.rkey) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            else => return self.unverified(arena, commit.did, path, err, indexed_at_us),
        } orelse return self.unverified(arena, commit.did, path, error.NoRecordProof, indexed_at_us);
        const state = self.verifyProof(arena, commit.did, path, proof) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            else => return self.unverified(arena, commit.did, path, err, indexed_at_us),
        };
        var operation: zat.firehose.RepoOp = .{
            .action = if (state.record == null) .delete else .create,
            .collection = commit.collection,
            .rkey = commit.rkey,
        };
        if (state.record) |record| {
            operation.cid = record.cid;
            operation.record = record.value;
        }
        try record_apply.applyOperation(self.pool, arena, self.collections, commit.did, operation, .{
            .commit_cid = state.commit_cid,
            .commit_rev = state.commit_rev,
            .indexed_at_us = indexed_at_us,
        });
        self.proven.keep(commit, state.commit_rev);
        const verify_ms = @divFloor(std.Io.Timestamp.now(self.io, .awake).nanoseconds - started, std.time.ns_per_ms);
        log.info("live verified {s}/{s} at rev {s}: verify {d}ms, brought by feed {s} {d}ms after it happened", .{
            commit.did,
            path,
            state.commit_rev,
            verify_ms,
            self.checkpoint.source,
            @divFloor(indexed_at_us - (happenedAt(.{ .commit = commit }) orelse commit.time_us), std.time.us_per_ms),
        });
    }

    /// Keep the proven state of a record space access checks read. One whose
    /// proof can't be had is marked unproven, which sends checks on that
    /// owner's collection to the repo until its next event or refresh.
    fn copyAccess(self: *Handler, arena: std.mem.Allocator, commit: zat.jetstream.CommitEvent, indexed_at_us: i64) !void {
        if (zat.Rkey.parse(commit.rkey) == null) return;
        const path = try arena.print("{s}/{s}", .{ commit.collection, commit.rkey });
        const state = self.proveAccess(arena, commit, path) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            else => {
                log.warn("access record {s}/{s} unproven: {}", .{ commit.did, path, err });
                return self.access.distrust(commit.did, commit.collection, commit.rkey, indexed_at_us);
            },
        };
        try access_copy.keepRecord(self.access, arena, commit.did, commit.collection, commit.rkey, state, indexed_at_us);
        self.proven.keep(commit, state.commit_rev);
        log.info("copied access record {s}/{s} at rev {s}", .{ commit.did, path, state.commit_rev });
    }

    fn proveAccess(self: *Handler, arena: std.mem.Allocator, commit: zat.jetstream.CommitEvent, path: []const u8) !record_proof_verifier.RecordState {
        const proof = (try self.proofs.fetch(arena, commit.did, commit.collection, commit.rkey)) orelse
            return error.NoRecordProof;
        return self.verifyProof(arena, commit.did, path, proof);
    }

    fn verifyProof(
        self: *Handler,
        arena: std.mem.Allocator,
        did: []const u8,
        path: []const u8,
        proof: []const u8,
    ) !record_proof_verifier.RecordState {
        const keys = self.key_cache.port();
        const key = try keys.resolve(arena, did, false);
        return record_proof_verifier.verifyRecord(arena, proof, path, did, key.publicKey()) catch |err| switch (err) {
            error.SignatureVerificationFailed => {
                const fresh = try keys.resolve(arena, did, true);
                return record_proof_verifier.verifyRecord(arena, proof, path, did, fresh.publicKey());
            },
            else => return err,
        };
    }

    /// No verified state for this event: fall back to a full verified repair
    /// now, and if that fails too, on the repository's next event.
    fn unverified(
        self: *Handler,
        arena: std.mem.Allocator,
        did: []const u8,
        path: []const u8,
        err: anyerror,
        indexed_at_us: i64,
    ) !void {
        log.warn("no verified proof for {s}/{s} ({}); repairing the repository", .{ did, path, err });
        const outcome = try self.projector.repair(arena, did, indexed_at_us);
        switch (outcome) {
            .applied, .idempotent, .stale => {},
            else => {
                self.watched.remove(did);
                log.warn("repair of {s} was not applied: {s}; it repairs on its next event", .{ did, @tagName(outcome) });
            },
        }
    }
};

fn parseHosts(allocator: std.mem.Allocator, encoded: []const u8) ![]const []const u8 {
    var hosts: std.ArrayList([]const u8) = .empty;
    errdefer hosts.deinit(allocator);
    var parts = std.mem.splitScalar(u8, encoded, ',');
    while (parts.next()) |raw| {
        const host = std.mem.trim(u8, raw, " \t\r\n");
        if (host.len == 0 or std.mem.findAny(u8, host, ":/ ") != null)
            return error.InvalidStreamHosts;
        try hosts.append(allocator, host);
    }
    if (hosts.items.len == 0) return error.InvalidStreamHosts;
    return hosts.toOwnedSlice(allocator);
}

fn nowMicros(io: std.Io) !i64 {
    const nanoseconds = std.Io.Timestamp.now(io, .real).nanoseconds;
    if (nanoseconds < 0) return error.InvalidSystemClock;
    return std.math.cast(i64, @divFloor(nanoseconds, 1000)) orelse
        error.InvalidSystemClock;
}

test "stream hosts are bare hostnames" {
    const hosts = try parseHosts(std.testing.allocator, "stream.waow.tech, jetstream1.us-east.bsky.network");
    defer std.testing.allocator.free(hosts);
    try std.testing.expectEqual(@as(usize, 2), hosts.len);
    try std.testing.expectEqualStrings("jetstream1.us-east.bsky.network", hosts[1]);
    try std.testing.expectError(error.InvalidStreamHosts, parseHosts(std.testing.allocator, "wss://bsky.network"));
    try std.testing.expectError(error.InvalidStreamHosts, parseHosts(std.testing.allocator, ""));
}

test "a new feed starts before the first one's checkpoint, and an old one where it stopped" {
    const minute = std.time.us_per_min;
    try std.testing.expectEqual(@as(i64, 70 * minute), startCursor(70 * minute, 90 * minute, 100 * minute));
    try std.testing.expectEqual(@as(i64, 80 * minute), startCursor(null, 90 * minute, 100 * minute));
    try std.testing.expectEqual(@as(i64, 90 * minute), startCursor(null, null, 100 * minute));
}

/// One artist's PDS, holding whichever profile the test says it has.
const FakePds = struct {
    const did = "did:plc:artist";
    const collection = "fm.plyr.dev.actor.profile";

    keypair: zat.Keypair,
    public_key: [33]u8,
    now: std.atomic.Value(u8) = .init(0),
    fetches: std.atomic.Value(usize) = .init(0),

    /// Event `n` leaves a profile named after it; every fourth deletes it.
    fn name(n: u8) ?[]const u8 {
        return if (n % 4 == 0) null else &.{'a' + n};
    }

    fn event(n: u8, rev: *const [13]u8, arrived_us: i64) zat.JetstreamEvent {
        return .{ .commit = .{
            .did = did,
            .time_us = arrived_us,
            .rev = rev,
            .operation = if (n % 4 == 0) .delete else .update,
            .collection = collection,
            .rkey = "self",
        } };
    }

    fn revOf(n: u8) [13]u8 {
        return zat.Tid.fromTimestamp(1_000 * (@as(u64, n) + 1), 1).str();
    }

    fn fetch(context: *anyopaque, a: std.mem.Allocator, _: []const u8, _: []const u8, _: []const u8) repository_source.Error!?[]const u8 {
        const self: *FakePds = @ptrCast(@alignCast(context));
        _ = self.fetches.fetchAdd(1, .acq_rel);
        return self.proof(a, self.now.load(.acquire)) catch error.RepositoryUnavailable;
    }

    fn proof(self: *FakePds, a: std.mem.Allocator, n: u8) ![]const u8 {
        var tree = zat.mst.Mst.init(a);
        var blocks: std.ArrayList(zat.car.Block) = .empty;
        const other = try zat.cbor.encodeAlloc(a, .{ .text = "something else in the repo" });
        try tree.put("com.example.other/self", try zat.Cid.forDagCbor(a, other));
        if (name(n)) |display_name| {
            const record = try zat.cbor.encodeAlloc(a, .{ .map = &.{
                .{ .key = "$type", .value = .{ .text = collection } },
                .{ .key = "createdAt", .value = .{ .text = "2026-12-30T00:00:00Z" } },
                .{ .key = "displayName", .value = .{ .text = display_name } },
            } });
            const cid = try zat.Cid.forDagCbor(a, record);
            try tree.put(collection ++ "/self", cid);
            try blocks.append(a, .{ .cid_raw = cid.raw, .data = record });
        }
        const rev = revOf(n);
        const signed = try zat.signCommit(a, .{ .did = did, .rev = &rev, .data = try tree.rootCid() }, &self.keypair);
        try blocks.append(a, .{ .cid_raw = signed.cid.raw, .data = signed.bytes });
        try tree.collectBlocks(&blocks);
        return zat.car.writeAlloc(a, .{ .roots = &.{signed.cid}, .blocks = blocks.items });
    }

    fn resolve(context: *anyopaque, a: std.mem.Allocator, _: []const u8, _: bool) @import("signing_key.zig").Error!@import("signing_key.zig").Key {
        const self: *FakePds = @ptrCast(@alignCast(context));
        return .{ .key_type = .p256, .raw = try a.dupe(u8, &self.public_key) };
    }
};

/// One running copy of the ingester, with both feeds.
const TestCopy = struct {
    watched: watched_module.WatchedRepositories,
    proven: ProvenRecords,
    keys: [2]cached_keys.CachedSigningKeyResolver,
    checkpoints: [2]cursor_module.Checkpoint,
    lags: [2]FeedLag = @splat(.{}),
    feeds: [2]Handler,

    fn start(self: *TestCopy, io: std.Io, pool: *pg.Pool, cursors: cursor_module.Store, pds: *FakePds) !void {
        const allocator = std.testing.allocator;
        self.watched = .init(allocator, io);
        try self.watched.add(FakePds.did);
        self.proven = .init(allocator, io);
        self.lags = @splat(.{});
        for (0..2) |i| {
            self.keys[i] = .init(allocator, io, 4, .{ .context = pds, .resolve_fn = FakePds.resolve });
            self.checkpoints[i] = try .init(cursors, cursor_sources[i], 0);
            self.checkpoints[i].flush_interval_us = 0;
            self.feeds[i] = .{
                .allocator = allocator,
                .io = io,
                .pool = pool,
                // every proof here verifies, so nothing falls back to a repair
                .projector = undefined,
                .collections = .{
                    .list = "fm.plyr.dev.list",
                    .track = "fm.plyr.dev.track",
                    .profile = FakePds.collection,
                    .like = "fm.plyr.dev.like",
                    .comment = "fm.plyr.dev.comment",
                },
                .access = .{ .pool = pool, .collections = &.{} },
                .key_cache = &self.keys[i],
                .proofs = .{ .context = pds, .fetch_fn = FakePds.fetch },
                .watched = &self.watched,
                .proven = &self.proven,
                .checkpoint = &self.checkpoints[i],
                .lag = &self.lags[i],
                .account_checks = undefined,
            };
        }
    }

    fn stop(self: *TestCopy) void {
        for (&self.keys) |*keys| keys.deinit();
        self.proven.deinit();
        self.watched.deinit();
    }

    fn bring(self: *TestCopy, feed: usize, n: u8, arrived_us: i64) !void {
        const rev = FakePds.revOf(n);
        try self.feeds[feed].process(FakePds.event(n, &rev, arrived_us));
    }

    fn bringAll(self: *TestCopy, feed: usize, failed: *std.atomic.Value(bool)) void {
        for (0..5) |_| for (5..12) |n|
            self.bring(feed, @intCast(n), @intCast(1_000 + n)) catch failed.store(true, .release);
    }
};

fn expectName(pool: *pg.Pool, expected: ?[]const u8) !void {
    var row = (try pool.row("SELECT display_name, deleted, (SELECT count(*) FROM plyr_index.profile_records) FROM plyr_index.profile_records", .{})).?;
    defer row.deinit() catch {};
    try std.testing.expectEqual(expected == null, try row.get(bool, 1));
    if (expected) |name| try std.testing.expectEqualStrings(name, (try row.get(?[]const u8, 0)).?);
    try std.testing.expectEqual(@as(i64, 1), try row.get(i64, 2));
}

test "PostgreSQL two feeds on two copies: doubles, late events and restarts leave the newest record" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const lock = @import("../testing/postgres_lock.zig");
    lock.lock(io);
    defer lock.unlock(io);
    var pool = try pg.Pool.initUri(io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 4 });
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
    try @import("../projection/postgres_profile_store.zig").createTestTable(pool);
    try @import("../projection/postgres_record_rejection_store.zig").createTestTable(pool);
    try @import("../identity/postgres_actor_identity_store.zig").createTestTable(pool);

    const keypair = try zat.Keypair.fromSecretKey(.p256, @as([32]u8, @splat(23)));
    var pds: FakePds = .{ .keypair = keypair, .public_key = try keypair.publicKey() };
    var cursors: postgres_cursor.PostgresRelayCursor = .{ .pool = pool };
    var one: TestCopy = undefined;
    try one.start(io, pool, cursors.store(), &pds);
    defer one.stop();
    var two: TestCopy = undefined;
    try two.start(io, pool, cursors.store(), &pds);
    defer two.stop();

    // the second feed is first with an edit; the first feed's late copies of it
    // and of the event before it change nothing and cost the PDS nothing
    pds.now.store(1, .release);
    try one.bring(0, 1, 101);
    pds.now.store(2, .release);
    try one.bring(1, 2, 102);
    try one.bring(0, 2, 300);
    try one.bring(1, 1, 103);
    try expectName(pool, FakePds.name(2));
    try std.testing.expectEqual(@as(usize, 2), pds.fetches.load(.acquire));

    // another copy proved the older state before the edit, and stores it after
    pds.now.store(1, .release);
    try two.bring(0, 1, 101);
    try expectName(pool, FakePds.name(2));

    // a delete only one feed brings stays, whatever older state turns up later
    pds.now.store(4, .release);
    try two.bring(0, 4, 400);
    try expectName(pool, null);
    pds.now.store(2, .release);
    try two.bring(1, 2, 104);
    try expectName(pool, null);

    // so after a restart the other feed still resumes from before it
    try std.testing.expectEqual(@as(?i64, 400), try cursors.store().load(cursor_sources[0]));
    try std.testing.expectEqual(@as(?i64, 104), try cursors.store().load(cursor_sources[1]));
    var restarted: TestCopy = undefined;
    try restarted.start(io, pool, cursors.store(), &pds);
    defer restarted.stop();
    try std.testing.expectEqual(@as(?i64, 104), restarted.checkpoints[1].persisted);
    try restarted.bring(1, 2, 104);
    try expectName(pool, null);

    // both feeds of both copies at once
    pds.now.store(11, .release);
    var failed: std.atomic.Value(bool) = .init(false);
    var threads: [4]std.Thread = undefined;
    for (&threads, 0..) |*thread, i|
        thread.* = try std.Thread.spawn(.{}, TestCopy.bringAll, .{ if (i < 2) &one else &two, i % 2, &failed });
    for (threads) |thread| thread.join();
    try std.testing.expect(!failed.load(.acquire));
    try expectName(pool, FakePds.name(11));
}

test {
    _ = @import("access_copy.zig");
    _ = @import("feed_lag.zig");
    _ = @import("proven_records.zig");
}
