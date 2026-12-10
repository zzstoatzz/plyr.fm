//! PostgreSQL reader for verified like records. A like names a track by uri;
//! its subject cid is the version that was liked and does not narrow a read.

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");
const lexicon_value = @import("../atproto/lexicon_value.zig");
const like = @import("../domain/like.zig");
const store_module = @import("like_query_store.zig");
const viewer_store = @import("viewer_like_store.zig");

const LikeQueryStore = store_module.LikeQueryStore;

pub const PostgresLikeQueryStore = struct {
    pool: *pg.Pool,

    pub fn store(self: *PostgresLikeQueryStore) LikeQueryStore {
        return .{
            .context = self,
            .list_by_subject_fn = listBySubjectOpaque,
            .list_record_keys_fn = listRecordKeysOpaque,
        };
    }

    pub fn viewerStore(self: *PostgresLikeQueryStore) viewer_store.Store {
        return .{ .context = self, .resolve_fn = resolveViewerLikesOpaque };
    }

    fn resolveViewerLikesOpaque(
        context: *anyopaque,
        allocator: std.mem.Allocator,
        request: viewer_store.Request,
    ) viewer_store.Store.Error![]const bool {
        const self: *PostgresLikeQueryStore = @ptrCast(@alignCast(context));
        const subjects_json = std.json.Stringify.valueAlloc(
            allocator,
            request.subjects,
            .{},
        ) catch return error.OutOfMemory;
        defer allocator.free(subjects_json);
        const conn = self.pool.acquire() catch return error.IndexUnavailable;
        defer self.pool.release(conn);
        var result = conn.query(viewer_query, .{
            subjects_json,
            request.actor_did,
            request.like_collection,
        }) catch |err| {
            logQueryError(conn, err);
            return error.IndexUnavailable;
        };
        defer result.deinit();
        const values = allocator.alloc(bool, request.subjects.len) catch return error.OutOfMemory;
        var count: usize = 0;
        while (result.next() catch return error.IndexUnavailable) |row| {
            if (count >= values.len) return error.CorruptProjection;
            const ordinal = row.get(i64, 0) catch return error.CorruptProjection;
            if (ordinal < 0 or @as(usize, @intCast(ordinal)) != count)
                return error.CorruptProjection;
            values[count] = row.get(bool, 1) catch return error.CorruptProjection;
            count += 1;
        }
        if (count != values.len) return error.CorruptProjection;
        return values;
    }

    fn listBySubjectOpaque(
        context: *anyopaque,
        allocator: std.mem.Allocator,
        request: store_module.SubjectRequest,
    ) LikeQueryStore.Error![]store_module.Item {
        const self: *PostgresLikeQueryStore = @ptrCast(@alignCast(context));
        const conn = self.pool.acquire() catch return error.IndexUnavailable;
        defer self.pool.release(conn);
        const limit: i64 = @intCast(request.limit);
        var result = if (request.after) |after|
            conn.query(after_query, .{
                request.subject_uri,
                request.like_collection,
                request.profile_collection,
                after.created_at_us,
                after.at_uri,
                limit,
            }) catch |err| {
                logQueryError(conn, err);
                return error.IndexUnavailable;
            }
        else
            conn.query(base_query, .{
                request.subject_uri,
                request.like_collection,
                request.profile_collection,
                limit,
            }) catch |err| {
                logQueryError(conn, err);
                return error.IndexUnavailable;
            };
        defer result.deinit();

        var items: std.ArrayList(store_module.Item) = .empty;
        errdefer items.deinit(allocator);
        while (result.next() catch return error.IndexUnavailable) |row| {
            const value = decodeRow(allocator, row, request) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => return error.CorruptProjection,
            };
            items.append(allocator, .{
                .value = value,
                .created_at_us = row.get(i64, 16) catch return error.CorruptProjection,
            }) catch return error.OutOfMemory;
        }
        return items.toOwnedSlice(allocator) catch return error.OutOfMemory;
    }

    fn listRecordKeysOpaque(
        context: *anyopaque,
        allocator: std.mem.Allocator,
        request: store_module.ActorSubjectRequest,
    ) LikeQueryStore.Error![]const []const u8 {
        const self: *PostgresLikeQueryStore = @ptrCast(@alignCast(context));
        return self.listRecordKeys(allocator, request);
    }

    fn listRecordKeys(
        self: PostgresLikeQueryStore,
        allocator: std.mem.Allocator,
        request: store_module.ActorSubjectRequest,
    ) LikeQueryStore.Error![]const []const u8 {
        var result = self.pool.query(
            \\SELECT record_uri, rkey
            \\FROM plyr_index.like_records
            \\WHERE owner_did = $1 AND subject_uri = $2
            \\  AND collection = $3 AND NOT deleted
            \\ORDER BY record_created_at_us DESC, record_uri DESC
            \\LIMIT 33
        , .{
            request.actor_did,
            request.subject_uri,
            request.like_collection,
        }) catch return error.IndexUnavailable;
        defer result.deinit();
        var rkeys: std.ArrayList([]const u8) = .empty;
        errdefer rkeys.deinit(allocator);
        while (result.next() catch return error.IndexUnavailable) |row| {
            const record_uri = row.get([]const u8, 0) catch return error.CorruptProjection;
            const rkey = row.get([]const u8, 1) catch return error.CorruptProjection;
            const parsed = zat.AtUri.parse(record_uri) orelse return error.CorruptProjection;
            if (!std.mem.eql(u8, parsed.authority(), request.actor_did) or
                !std.mem.eql(u8, parsed.collection() orelse return error.CorruptProjection, request.like_collection) or
                !std.mem.eql(u8, parsed.rkey() orelse return error.CorruptProjection, rkey))
                return error.CorruptProjection;
            rkeys.append(allocator, allocator.dupe(u8, rkey) catch return error.OutOfMemory) catch
                return error.OutOfMemory;
        }
        return rkeys.toOwnedSlice(allocator) catch return error.OutOfMemory;
    }
};

fn decodeRow(
    allocator: std.mem.Allocator,
    row: anytype,
    request: store_module.SubjectRequest,
) !like.Like {
    const record_uri = try duplicate(allocator, try row.get([]const u8, 0));
    const record_cid = try duplicate(allocator, try row.get([]const u8, 1));
    const owner_did = try duplicate(allocator, try row.get([]const u8, 2));
    const collection = try duplicate(allocator, try row.get([]const u8, 3));
    const rkey = try duplicate(allocator, try row.get([]const u8, 4));
    const parsed_uri = zat.AtUri.parse(record_uri) orelse return error.CorruptLikeUri;
    if (zat.Did.parse(owner_did) == null or
        !std.mem.eql(u8, parsed_uri.authority(), owner_did) or
        !std.mem.eql(u8, parsed_uri.collection() orelse return error.CorruptLikeUri, collection) or
        !std.mem.eql(u8, parsed_uri.rkey() orelse return error.CorruptLikeUri, rkey) or
        !std.mem.eql(u8, collection, request.like_collection))
        return error.CorruptLikeUri;
    try validateCid(allocator, record_cid);

    const subject_uri = try duplicate(allocator, try row.get([]const u8, 5));
    const subject_cid = try duplicate(allocator, try row.get([]const u8, 6));
    if (!std.mem.eql(u8, subject_uri, request.subject_uri))
        return error.CorruptSubject;
    try validateCid(allocator, subject_cid);
    const created_at = try duplicate(allocator, try row.get([]const u8, 7));
    if (!lexicon_value.validDatetime(created_at)) return error.CorruptCreatedAt;

    const commit_cid = try duplicate(allocator, try row.get([]const u8, 8));
    try validateCid(allocator, commit_cid);
    const commit_rev = try duplicate(allocator, try row.get([]const u8, 9));
    const indexed_at_us = try row.get(i64, 10);
    if (zat.Tid.parse(commit_rev) == null or indexed_at_us < 0)
        return error.CorruptProof;

    const handle = try duplicateOptional(allocator, try row.get(?[]const u8, 11));
    const display_name = try duplicateOptional(allocator, try row.get(?[]const u8, 12));
    const avatar = try duplicateOptional(allocator, try row.get(?[]const u8, 13));
    if ((handle == null) != (display_name == null)) return error.CorruptActorProfile;
    if (handle) |value| {
        if (zat.Handle.parse(value) == null) return error.CorruptActorProfile;
    } else if (avatar != null) return error.CorruptActorProfile;
    if (avatar) |value| if (!lexicon_value.validUri(value)) return error.CorruptActorProfile;
    const authored_avatar = try row.get(bool, 14);
    if (authored_avatar and avatar == null) return error.CorruptActorProfile;
    const account_source = try parseAccountSource(try row.get([]const u8, 15));

    return .{
        .record = .{
            .uri = record_uri,
            .cid = record_cid,
            .collection = collection,
            .rkey = rkey,
        },
        .actor = .{
            .did = owner_did,
            .profile = if (handle) |present| .{
                .handle = present,
                .display_name = display_name.?,
                .avatar_url = avatar,
            } else null,
        },
        .subject = .{ .uri = subject_uri, .cid = subject_cid },
        .created_at = created_at,
        .sources = .{
            .actor_profile = if (handle == null)
                .derived
            else if (authored_avatar)
                .mixed
            else
                .legacy_projection,
            .account_availability = account_source,
        },
        .projection = .{
            .commit_cid = commit_cid,
            .commit_rev = commit_rev,
            .indexed_at_us = indexed_at_us,
        },
    };
}

fn parseAccountSource(value: []const u8) !@import("../domain/track.zig").Source {
    if (std.mem.eql(u8, value, "verified_repository")) return .verified_repo;
    if (std.mem.eql(u8, value, "current_pds")) return .current_pds;
    return error.CorruptAccountSource;
}

fn validateCid(allocator: std.mem.Allocator, value: []const u8) !void {
    const parsed = try zat.Cid.fromString(allocator, value);
    defer allocator.free(parsed.raw);
    if (parsed.codec() != zat.cbor.Codec.dag_cbor) return error.CorruptCid;
}

fn duplicate(allocator: std.mem.Allocator, value: []const u8) ![]const u8 {
    return allocator.dupe(u8, value);
}

fn duplicateOptional(allocator: std.mem.Allocator, value: ?[]const u8) !?[]const u8 {
    return if (value) |present| try duplicate(allocator, present) else null;
}

fn logQueryError(conn: *pg.Conn, err: anyerror) void {
    if (conn.err) |pg_err|
        std.log.err("verified like query failed: {}: {s}", .{ err, pg_err.message })
    else
        std.log.err("verified like query failed: {}", .{err});
}

const columns =
    \\SELECT
    \\  likes.record_uri,
    \\  likes.record_cid,
    \\  likes.owner_did,
    \\  likes.collection,
    \\  likes.rkey,
    \\  likes.subject_uri,
    \\  likes.subject_cid,
    \\  likes.record_created_at,
    \\  likes.commit_cid,
    \\  likes.commit_rev,
    \\  likes.indexed_at_us,
    \\  lower(actor.handle),
    \\  actor.display_name,
    \\  CASE WHEN actor.did IS NULL THEN NULL ELSE CASE WHEN actor.avatar_url IS NOT NULL AND profile.avatar LIKE 'https://cdn.bsky.app/img/avatar/plain/%' THEN actor.avatar_url ELSE COALESCE(NULLIF(profile.avatar, ''), actor.avatar_url) END END,
    \\  actor.did IS NOT NULL AND profile.avatar IS NOT NULL AND profile.avatar <> '' AND (actor.avatar_url IS NULL OR profile.avatar NOT LIKE 'https://cdn.bsky.app/img/avatar/plain/%'),
    \\  availability.evidence_source,
    \\  likes.record_created_at_us
;

const joins =
    \\FROM plyr_index.like_records AS likes
    \\JOIN plyr_index.account_availability AS availability
    \\  ON availability.repo_did = likes.owner_did AND availability.available
    \\LEFT JOIN plyr_index.actor_identities AS actor
    \\  ON actor.did = likes.owner_did
    \\LEFT JOIN plyr_index.profile_records AS profile
    \\  ON profile.owner_did = likes.owner_did AND profile.collection = $3
    \\  AND profile.rkey = 'self' AND NOT profile.deleted
;

const where =
    \\WHERE likes.subject_uri = $1
    \\  AND likes.collection = $2 AND NOT likes.deleted
    \\  AND likes.record_created_at_us IS NOT NULL
;

const base_query = columns ++ "\n" ++ joins ++ "\n" ++ where ++ "\n" ++
    \\ORDER BY likes.record_created_at_us DESC, likes.record_uri DESC
    \\LIMIT $4::bigint
;

const after_query = columns ++ "\n" ++ joins ++ "\n" ++ where ++ "\n" ++
    \\  AND (
    \\    likes.record_created_at_us < $4::bigint
    \\    OR (likes.record_created_at_us = $4::bigint
    \\      AND likes.record_uri < $5)
    \\  )
    \\ORDER BY likes.record_created_at_us DESC, likes.record_uri DESC
    \\LIMIT $6::bigint
;

const viewer_query =
    \\WITH requested AS (
    \\  SELECT (ordinality - 1)::bigint AS ordinal,
    \\    value->>'uri' AS subject_uri
    \\  FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY
    \\)
    \\SELECT requested.ordinal, bool_or(likes.record_uri IS NOT NULL) AS liked
    \\FROM requested
    \\LEFT JOIN plyr_index.like_records AS likes
    \\  ON likes.owner_did = $2 AND likes.collection = $3 AND NOT likes.deleted
    \\  AND likes.subject_uri = requested.subject_uri
    \\GROUP BY requested.ordinal
    \\ORDER BY requested.ordinal
;

test "PostgreSQL likes match the track by uri, whatever version was liked, and need available actors" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    const io = threaded.io();
    const lock = @import("../testing/postgres_lock.zig");
    lock.lock(io);
    defer lock.unlock(io);
    const database_uri = try std.Uri.parse(std.mem.span(url_z));
    var pool = try pg.Pool.initUri(io, allocator, database_uri, .{ .size = 1 });
    defer pool.deinit();
    try requireDisposableDatabase(pool, allocator);
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    try @import("../projection/postgres_like_store.zig").createTestTable(pool);
    try @import("../projection/postgres_profile_store.zig").createTestTable(pool);
    try @import("../account/postgres_availability_store.zig").createTestTable(pool);
    try @import("../identity/postgres_actor_identity_store.zig").createTestTable(pool);

    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const record_cid = try (try zat.Cid.forDagCbor(a, "like-record")).toString(a);
    const subject_cid = try (try zat.Cid.forDagCbor(a, "track-record")).toString(a);
    const stale_cid = try (try zat.Cid.forDagCbor(a, "stale-track-record")).toString(a);
    const commit_cid = try (try zat.Cid.forDagCbor(a, "commit")).toString(a);
    const rev = zat.Tid.fromTimestamp(1_000, 1).str();
    const subject_uri = "at://did:plc:artist/fm.plyr.dev.track/song";
    const like_collection = "fm.plyr.dev.like";
    const profile_collection = "fm.plyr.dev.actor.profile";

    _ = try pool.exec(
        \\INSERT INTO plyr_index.actor_identities VALUES
        \\  ('did:plc:listenerone', 'one.example', 'One', 'https://legacy.example/one.jpg', NULL, 0, 0, 0),
        \\  ('did:plc:listenertwo', 'two.example', 'Two', NULL, NULL, 0, 0, 0)
    , .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.account_availability VALUES
        \\  ('did:plc:listenerone', true, NULL, 'verified_repository', $1, $2, NULL, 1000),
        \\  ('did:plc:listenertwo', true, NULL, 'verified_repository', $1, $2, NULL, 1000),
        \\  ('did:plc:stale', true, NULL, 'verified_repository', $1, $2, NULL, 1000),
        \\  ('did:plc:unavailable', false, 'suspended', 'current_pds', NULL, NULL, 'https://pds.example', 1000)
    , .{ rev, commit_cid });
    _ = try pool.exec(
        \\INSERT INTO plyr_index.profile_records VALUES (
        \\  'at://did:plc:listenerone/fm.plyr.dev.actor.profile/self',
        \\  $1, 'did:plc:listenerone', $2, 'self', 'https://pds.example/one.jpg',
        \\  NULL, '2026-08-09T00:00:00Z', NULL, false, $3, $4, 1000
        \\)
    , .{ record_cid, profile_collection, commit_cid, rev });
    _ = try pool.exec(
        \\INSERT INTO plyr_index.like_records VALUES
        \\  ('at://did:plc:listenerone/fm.plyr.dev.like/one', $1, 'did:plc:listenerone', $2, 'one', $3, $4, '2026-08-09T04:00:00Z', false, $5, $6, 1000),
        \\  ('at://did:plc:listenertwo/fm.plyr.dev.like/two', $1, 'did:plc:listenertwo', $2, 'two', $3, $4, '2026-08-09T01:00:00Z', false, $5, $6, 1000),
        \\  ('at://did:plc:stale/fm.plyr.dev.like/stale', $1, 'did:plc:stale', $2, 'stale', $3, $7, '2026-08-09T03:00:00Z', false, $5, $6, 1000),
        \\  ('at://did:plc:unavailable/fm.plyr.dev.like/gone', $1, 'did:plc:unavailable', $2, 'gone', $3, $4, '2026-08-09T02:00:00Z', false, $5, $6, 1000)
    , .{ record_cid, like_collection, subject_uri, subject_cid, commit_cid, rev, stale_cid });

    var implementation: PostgresLikeQueryStore = .{ .pool = pool };
    const first = try implementation.store().listBySubject(a, .{
        .subject_uri = subject_uri,
        .like_collection = like_collection,
        .profile_collection = profile_collection,
        .limit = 1,
        .after = null,
    });
    try std.testing.expectEqual(@as(usize, 1), first.len);
    try std.testing.expectEqualStrings("did:plc:listenerone", first[0].value.actor.did);
    try std.testing.expectEqualStrings("one.example", first[0].value.actor.profile.?.handle);
    try std.testing.expectEqual(
        @import("../domain/track.zig").Source.mixed,
        first[0].value.sources.actor_profile,
    );
    const existing_rkeys = try implementation.store().listRecordKeys(a, .{
        .actor_did = "did:plc:listenerone",
        .subject_uri = subject_uri,
        .like_collection = like_collection,
    });
    try std.testing.expectEqual(@as(usize, 1), existing_rkeys.len);
    try std.testing.expectEqualStrings("one", existing_rkeys[0]);
    try std.testing.expectEqual(@as(usize, 0), (try implementation.store().listRecordKeys(a, .{
        .actor_did = "did:plc:nobody",
        .subject_uri = subject_uri,
        .like_collection = like_collection,
    })).len);
    const viewer = try implementation.viewerStore().resolve(a, .{
        .actor_did = "did:plc:listenerone",
        .like_collection = like_collection,
        .subjects = &.{
            .{ .uri = subject_uri },
            .{ .uri = "at://did:plc:artist/fm.plyr.dev.track/missing" },
        },
    });
    try std.testing.expectEqualSlices(bool, &.{ true, false }, viewer);
    // liked before the artist edited the track: the like names an older cid
    const stale_viewer = try implementation.viewerStore().resolve(a, .{
        .actor_did = "did:plc:stale",
        .like_collection = like_collection,
        .subjects = &.{.{ .uri = subject_uri }},
    });
    try std.testing.expectEqualSlices(bool, &.{true}, stale_viewer);
    const stale_rkeys = try implementation.store().listRecordKeys(a, .{
        .actor_did = "did:plc:stale",
        .subject_uri = subject_uri,
        .like_collection = like_collection,
    });
    try std.testing.expectEqual(@as(usize, 1), stale_rkeys.len);
    const second = try implementation.store().listBySubject(a, .{
        .subject_uri = subject_uri,
        .like_collection = like_collection,
        .profile_collection = profile_collection,
        .limit = 2,
        .after = .{
            .created_at_us = first[0].created_at_us,
            .at_uri = first[0].value.record.uri,
        },
    });
    try std.testing.expectEqual(@as(usize, 2), second.len);
    try std.testing.expectEqualStrings("did:plc:stale", second[0].value.actor.did);
    try std.testing.expectEqualStrings(stale_cid, second[0].value.subject.cid);
    try std.testing.expectEqualStrings("did:plc:listenertwo", second[1].value.actor.did);
}

fn requireDisposableDatabase(pool: *pg.Pool, allocator: std.mem.Allocator) !void {
    var row = (try pool.row("SELECT current_database()", .{})).?;
    const name = try allocator.dupe(u8, try row.get([]const u8, 0));
    defer allocator.free(name);
    try row.deinit();
    if (!std.mem.eql(u8, name, "zig_test")) return error.UnsafeTestDatabase;
}
