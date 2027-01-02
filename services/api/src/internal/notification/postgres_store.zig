//! PostgreSQL notifications: one list per account, newest first, that triggers
//! keep in step with the records (migrations 0099 and 0100), plus one read-watermark row
//! per account. Every read is one trip and walks only the rows it returns.
//!
//! Each notification sorts by its record's createdAt, clamped to when plyr
//! indexed the record so a future-dated record cannot pin itself above
//! everything else. Neither value moves when a repository is re-verified or
//! the projection is rebuilt, so read state survives both.

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");
const store_module = @import("store.zig");
const mirror_store = @import("../delivery/postgres_mirror_store.zig");
const postgres_test_lock = @import("../testing/postgres_lock.zig");

const NotificationStore = store_module.NotificationStore;
const Error = NotificationStore.Error;

pub const PostgresNotificationStore = struct {
    pool: *pg.Pool,

    pub fn store(self: *PostgresNotificationStore) NotificationStore {
        return .{
            .context = self,
            .list_fn = listOpaque,
            .count_unread_fn = countUnreadOpaque,
            .mark_seen_fn = markSeenOpaque,
        };
    }

    fn listOpaque(context: *anyopaque, allocator: std.mem.Allocator, request: store_module.ListRequest) Error!store_module.Listing {
        const self: *PostgresNotificationStore = @ptrCast(@alignCast(context));
        const conn = self.pool.acquire() catch return error.IndexUnavailable;
        defer self.pool.release(conn);
        const limit: i64 = @intCast(request.limit);
        const collections = request.collections;
        var result = if (request.before) |before|
            conn.query(before_query, .{
                request.recipient_did,
                collections.track,
                collections.profile,
                limit,
                before.created_at_us,
                before.at_uri,
            }) catch |err| {
                logQueryError(conn, err);
                return error.IndexUnavailable;
            }
        else
            conn.query(first_query, .{
                request.recipient_did,
                collections.track,
                collections.profile,
                limit,
            }) catch |err| {
                logQueryError(conn, err);
                return error.IndexUnavailable;
            };
        defer result.deinit();

        var items: std.ArrayList(store_module.Item) = .empty;
        errdefer items.deinit(allocator);
        var seen_at_us: ?i64 = null;
        while (result.next() catch return error.IndexUnavailable) |row| {
            seen_at_us = row.get(?i64, 0) catch return error.CorruptProjection;
            // no reason: nothing on the page, only the watermark
            if ((row.get(?[]const u8, 1) catch return error.CorruptProjection) == null) continue;
            const item = decodeRow(allocator, row, request) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => return error.CorruptProjection,
            };
            items.append(allocator, item) catch return error.OutOfMemory;
        }
        if (seen_at_us) |seen| if (seen < 0) return error.CorruptProjection;
        return .{
            .items = items.toOwnedSlice(allocator) catch return error.OutOfMemory,
            .seen_at_us = seen_at_us,
        };
    }

    fn countUnreadOpaque(context: *anyopaque, recipient_did: []const u8, collections: store_module.Collections) Error!i64 {
        const self: *PostgresNotificationStore = @ptrCast(@alignCast(context));
        const conn = self.pool.acquire() catch return error.IndexUnavailable;
        defer self.pool.release(conn);
        var row = (conn.row(count_query, .{
            recipient_did,
            collections.track,
            @as(i64, store_module.unread_cap),
        }) catch |err| {
            logQueryError(conn, err);
            return error.IndexUnavailable;
        }) orelse return error.CorruptProjection;
        defer row.deinit() catch {};
        const count = row.get(i64, 0) catch return error.CorruptProjection;
        if (count < 0) return error.CorruptProjection;
        return count;
    }

    fn markSeenOpaque(context: *anyopaque, recipient_did: []const u8, seen_at: []const u8) Error!i64 {
        const self: *PostgresNotificationStore = @ptrCast(@alignCast(context));
        const conn = self.pool.acquire() catch return error.IndexUnavailable;
        defer self.pool.release(conn);
        // the api's role defaults to read-only transactions; this is its one
        // owned write, so it asks for a writable one explicitly
        _ = conn.exec("BEGIN READ WRITE", .{}) catch |err| {
            logQueryError(conn, err);
            return error.IndexUnavailable;
        };
        var committed = false;
        defer if (!committed) {
            _ = conn.exec("ROLLBACK", .{}) catch {};
        };
        var row = (conn.row(mark_seen_query, .{ recipient_did, seen_at }) catch |err| {
            logQueryError(conn, err);
            return error.IndexUnavailable;
        }) orelse return error.IndexUnavailable;
        const stored = row.get(i64, 0) catch {
            finishRow(&row) catch {};
            return error.CorruptProjection;
        };
        finishRow(&row) catch return error.IndexUnavailable;
        _ = conn.exec("COMMIT", .{}) catch |err| {
            logQueryError(conn, err);
            return error.IndexUnavailable;
        };
        committed = true;
        return stored;
    }
};

fn finishRow(row: *pg.QueryRow) !void {
    row.deinit() catch |err| {
        row.result.deinit();
        return err;
    };
}

fn decodeRow(allocator: std.mem.Allocator, row: anytype, request: store_module.ListRequest) !store_module.Item {
    const reason = store_module.Reason.parse(try row.get([]const u8, 1)) orelse return error.CorruptReason;
    const uri = try allocator.dupe(u8, try row.get([]const u8, 2));
    const cid = try allocator.dupe(u8, try row.get([]const u8, 3));
    const author_did = try allocator.dupe(u8, try row.get([]const u8, 4));
    const subject_uri = try allocator.dupe(u8, try row.get([]const u8, 5));
    const subject_title = try allocator.dupe(u8, try row.get([]const u8, 6));
    const created_at = try allocator.dupe(u8, try row.get([]const u8, 7));
    const sort_at_us = try row.get(i64, 8);
    const handle = try duplicateOptional(allocator, try row.get(?[]const u8, 9));
    const display_name = try duplicateOptional(allocator, try row.get(?[]const u8, 10));
    const avatar = try duplicateOptional(allocator, try row.get(?[]const u8, 11));
    const comment: ?store_module.Comment = if (try duplicateOptional(allocator, try row.get(?[]const u8, 12))) |text|
        .{ .text = text, .timestamp_ms = try row.get(i64, 13) }
    else
        null;
    const share: ?store_module.Share = if (try duplicateOptional(allocator, try row.get(?[]const u8, 14))) |app| .{
        .app = app,
        .text = try duplicateOptional(allocator, try row.get(?[]const u8, 15)),
        .url = try duplicateOptional(allocator, try row.get(?[]const u8, 16)),
    } else null;

    // the projection's own invariants, checked rather than trusted
    const parsed = zat.AtUri.parse(uri) orelse return error.CorruptUri;
    if (!std.mem.eql(u8, parsed.authority(), author_did) or zat.Did.parse(author_did) == null)
        return error.CorruptUri;
    if (std.mem.eql(u8, author_did, request.recipient_did)) return error.CorruptAuthor;
    const subject = zat.AtUri.parse(subject_uri) orelse return error.CorruptSubject;
    switch (reason) {
        .like, .comment, .share => if (!std.mem.eql(u8, subject.authority(), request.recipient_did)) return error.CorruptSubject,
        .feature => if (!std.mem.eql(u8, subject_uri, uri)) return error.CorruptSubject,
    }
    if ((reason == .comment) != (comment != null)) return error.CorruptComment;
    if ((reason == .share) != (share != null)) return error.CorruptShare;
    if (comment) |written| if (written.text.len == 0 or written.timestamp_ms < 0) return error.CorruptComment;
    if (sort_at_us < 0) return error.CorruptSortKey;
    if (handle) |value| if (zat.Handle.parse(value) == null) return error.CorruptAuthor;

    return .{
        .reason = reason,
        .uri = uri,
        .cid = cid,
        .author = .{
            .did = author_did,
            .handle = handle,
            .display_name = display_name,
            .avatar = avatar,
        },
        .subject_uri = subject_uri,
        .subject_title = subject_title,
        .created_at = created_at,
        .sort_at_us = sort_at_us,
        .comment = comment,
        .share = share,
    };
}

fn duplicateOptional(allocator: std.mem.Allocator, value: ?[]const u8) !?[]const u8 {
    return if (value) |present| try allocator.dupe(u8, present) else null;
}

fn logQueryError(conn: *pg.Conn, err: anyerror) void {
    if (conn.err) |pg_err|
        std.log.err("notification query failed: {}: {s}", .{ err, pg_err.message })
    else
        std.log.err("notification query failed: {}", .{err});
}

// Which of an account's rows show: $1 recipient DID, $2 track collection.
// These can change under a row without the record behind it changing, so they
// are asked here, of the rows a read walks. Someone who shared a track may
// have nothing here, and then share_records knows if their account is on.
const showing =
    \\FROM plyr_index.notifications AS n
    \\LEFT JOIN plyr_index.account_availability AS author ON author.repo_did = n.author_did
    \\JOIN plyr_index.track_records AS track
    \\  ON track.record_uri = n.subject_uri AND NOT track.deleted AND track.collection = $2
    \\WHERE n.recipient_did = $1
    \\  AND COALESCE(author.available, n.reason = 'share')
    \\  AND (n.reason <> 'comment' OR EXISTS (
    \\    SELECT 1 FROM plyr_account.preferences AS settings
    \\    WHERE settings.owner_did = $1 AND settings.value->'allowComments' = 'true'::jsonb))
    \\  AND (n.reason <> 'feature' OR (track.audio_space IS NULL AND track.support_gate_type IS NULL
    \\    AND NOT 
++ mirror_store.awaitingCopy("track") ++ "))\n";

const newest_first = "ORDER BY n.sort_at_us DESC, n.uri DESC\n";

/// The page first, from the one index, then the words for the rows on it. One
/// row always comes back, so the watermark does too when the page is empty.
/// $3 profile collection, $4 limit
fn listQuery(comptime older: []const u8) []const u8 {
    return
    \\WITH page AS MATERIALIZED (
    \\  SELECT n.*, track.title, track.record_cid, track.record_created_at
    \\
    ++ showing ++ older ++ newest_first ++
        \\  LIMIT $4::bigint
        \\)
        \\SELECT seen.at_us, n.reason, n.uri,
        \\  COALESCE(likes.record_cid, comments.record_cid, shares.record_cid, n.record_cid),
        \\  n.author_did, n.subject_uri, n.title,
        \\  COALESCE(likes.record_created_at, comments.record_created_at, shares.record_created_at, n.record_created_at),
        \\  n.sort_at_us, lower(actor.handle), actor.display_name,
        \\  CASE WHEN actor.did IS NULL THEN NULL ELSE CASE WHEN actor.avatar_url IS NOT NULL AND profile.avatar LIKE 'https://cdn.bsky.app/img/avatar/plain/%' THEN actor.avatar_url ELSE COALESCE(NULLIF(profile.avatar, ''), actor.avatar_url) END END,
        \\  comments.text, comments.timestamp_ms, shares.app, shares.text, shares.url
        \\FROM (SELECT (SELECT seen_at_us FROM plyr_account.notification_seen WHERE owner_did = $1) AS at_us) AS seen
        \\LEFT JOIN page AS n ON TRUE
        \\LEFT JOIN plyr_index.like_records AS likes ON n.reason = 'like' AND likes.record_uri = n.uri
        \\LEFT JOIN plyr_index.comment_records AS comments ON n.reason = 'comment' AND comments.record_uri = n.uri
        \\LEFT JOIN plyr_index.share_records AS shares ON n.reason = 'share' AND shares.record_uri = n.uri AND shares.subject_uri = n.subject_uri
        \\LEFT JOIN plyr_index.actor_identities AS actor ON actor.did = n.author_did
        \\LEFT JOIN plyr_index.profile_records AS profile
        \\  ON profile.owner_did = n.author_did AND profile.collection = $3
        \\  AND profile.rkey = 'self' AND NOT profile.deleted
        \\
    ++ newest_first;
}

const first_query = listQuery("");

// $5, $6: the cursor's (sort instant, uri)
const before_query = listQuery("  AND (n.sort_at_us, n.uri) < ($5::bigint, $6::text)\n");

// $3 where counting stops. Ordered so it walks the index from the newest row
// and stops, whatever the planner guesses about the account.
const count_query =
    "SELECT count(*)::bigint FROM (SELECT 1\n" ++ showing ++
    \\  AND n.sort_at_us > COALESCE(
    \\    (SELECT seen_at_us FROM plyr_account.notification_seen WHERE owner_did = $1), -1)
    \\
    ++ newest_first ++ "LIMIT $3::bigint) AS unread";

const mark_seen_query =
    \\INSERT INTO plyr_account.notification_seen (owner_did, seen_at_us)
    \\VALUES ($1, LEAST(
    \\  (extract(epoch FROM $2::timestamptz) * 1000000)::bigint,
    \\  (extract(epoch FROM clock_timestamp()) * 1000000)::bigint))
    \\ON CONFLICT (owner_did) DO UPDATE SET
    \\  seen_at_us = GREATEST(plyr_account.notification_seen.seen_at_us, EXCLUDED.seen_at_us),
    \\  updated_at = clock_timestamp()
    \\RETURNING seen_at_us
;

// --- tests -----------------------------------------------------------------

test "PostgreSQL notifications: likes and features, newest first, read by watermark" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    const database_uri = try std.Uri.parse(std.mem.span(url_z));
    var pool = try pg.Pool.initUri(io, allocator, database_uri, .{ .size = 1 });
    defer pool.deinit();
    var name = (try pool.row("SELECT current_database()", .{})).?;
    const disposable = std.mem.eql(u8, try name.get([]const u8, 0), "zig_test");
    try name.deinit();
    if (!disposable) return error.UnsafeTestDatabase;

    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    try @import("../projection/postgres_track_store.zig").createTestTable(pool);
    try mirror_store.createTestTables(pool);
    try @import("../projection/postgres_like_store.zig").createTestTable(pool);
    try @import("../projection/postgres_comment_store.zig").createTestTable(pool);
    try @import("../projection/postgres_profile_store.zig").createTestTable(pool);
    try @import("../account/postgres_availability_store.zig").createTestTable(pool);
    try @import("../identity/postgres_actor_identity_store.zig").createTestTable(pool);
    _ = try pool.exec(@embedFile("migration_0039_notification_seen"), .{});
    _ = try pool.exec("CREATE TABLE plyr_account.preferences (owner_did TEXT PRIMARY KEY, value JSONB NOT NULL)", .{});
    _ = try pool.exec(@embedFile("migration_0099_notifications"), .{});
    try @import("../share/postgres_store.zig").createTestTables(pool);

    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const a = arena_state.allocator();
    const cid = try (try zat.Cid.forDagCbor(a, "record")).toString(a);
    const commit = try (try zat.Cid.forDagCbor(a, "commit")).toString(a);
    const rev = zat.Tid.fromTimestamp(1_000, 1).str();
    const me = "did:plc:artist";
    const collections: store_module.Collections = .{
        .track = "fm.plyr.dev.track",
        .profile = "fm.plyr.dev.actor.profile",
    };
    // indexed far later than created, except where noted
    const late: i64 = 4_000_000_000_000_000;

    _ = try pool.exec(
        \\INSERT INTO plyr_index.account_availability VALUES
        \\  ('did:plc:artist', true, NULL, 'verified_repository', $1, $2, NULL, 1000),
        \\  ('did:plc:fan', true, NULL, 'verified_repository', $1, $2, NULL, 1000),
        \\  ('did:plc:peer', true, NULL, 'verified_repository', $1, $2, NULL, 1000),
        \\  ('did:plc:gone', false, 'suspended', 'current_pds', NULL, NULL, 'https://pds.example', 1000)
    , .{ rev, commit });
    _ = try pool.exec(
        \\INSERT INTO plyr_index.actor_identities VALUES
        \\  ('did:plc:fan', 'Fan.Example', 'Fan', 'https://cdn.example/fan.jpg', NULL, 0, 0, 0)
    , .{});

    const track_columns =
        \\INSERT INTO plyr_index.track_records (record_uri, record_cid, owner_did, collection, rkey,
        \\  title, artist_name, file_type, record_created_at, audio_url, featured_dids, audio_space,
        \\  deleted, commit_cid, commit_rev, indexed_at_us)
    ;
    _ = try pool.exec(track_columns ++
        \\ VALUES
        \\  ('at://did:plc:artist/fm.plyr.dev.track/song', $1, 'did:plc:artist', 'fm.plyr.dev.track', 'song',
        \\   'Song', 'Artist', 'mp3', '2026-01-01T00:00:00Z', 'https://a.example/song.mp3', '{}', NULL, false, $2, $3, $4),
        \\  ('at://did:plc:peer/fm.plyr.dev.track/collab', $1, 'did:plc:peer', 'fm.plyr.dev.track', 'collab',
        \\   'Collab', 'Peer', 'mp3', '2026-01-03T00:00:00Z', 'https://a.example/collab.mp3', '{did:plc:artist}', NULL, false, $2, $3, $4),
        \\  ('at://did:plc:peer/fm.plyr.dev.track/secret', $1, 'did:plc:peer', 'fm.plyr.dev.track', 'secret',
        \\   'Secret', 'Peer', 'mp3', '2026-01-04T00:00:00Z', 'https://a.example/secret.mp3', '{did:plc:artist}', 'at://did:plc:peer/space/x/y', false, $2, $3, $4),
        \\  ('at://did:plc:artist/fm.plyr.dev.track/self', $1, 'did:plc:artist', 'fm.plyr.dev.track', 'self',
        \\   'Self', 'Artist', 'mp3', '2026-01-05T00:00:00Z', 'https://a.example/self.mp3', '{did:plc:artist}', NULL, false, $2, $3, $4)
    , .{ cid, commit, rev, late });

    const like_columns =
        \\INSERT INTO plyr_index.like_records (record_uri, record_cid, owner_did, collection, rkey,
        \\  subject_uri, subject_cid, record_created_at, deleted, commit_cid, commit_rev, indexed_at_us)
    ;
    _ = try pool.exec(like_columns ++
        \\ VALUES
        \\  ('at://did:plc:fan/fm.plyr.dev.like/a', $1, 'did:plc:fan', 'fm.plyr.dev.like', 'a',
        \\   'at://did:plc:artist/fm.plyr.dev.track/song', $1, '2026-01-02T00:00:00Z', false, $2, $3, $4),
        \\  ('at://did:plc:artist/fm.plyr.dev.like/mine', $1, 'did:plc:artist', 'fm.plyr.dev.like', 'mine',
        \\   'at://did:plc:artist/fm.plyr.dev.track/song', $1, '2026-01-06T00:00:00Z', false, $2, $3, $4),
        \\  ('at://did:plc:gone/fm.plyr.dev.like/b', $1, 'did:plc:gone', 'fm.plyr.dev.like', 'b',
        \\   'at://did:plc:artist/fm.plyr.dev.track/song', $1, '2026-01-07T00:00:00Z', false, $2, $3, $4),
        \\  ('at://did:plc:peer/fm.plyr.dev.like/c', NULL, 'did:plc:peer', 'fm.plyr.dev.like', 'c',
        \\   NULL, NULL, NULL, true, $2, $3, $4),
        \\  ('at://did:plc:peer/fm.plyr.dev.like/future', $1, 'did:plc:peer', 'fm.plyr.dev.like', 'future',
        \\   'at://did:plc:artist/fm.plyr.dev.track/song', $1, '2999-01-01T00:00:00Z', false, $2, $3, 1767484800000000)
    , .{ cid, commit, rev, late });

    _ = try pool.exec(
        \\INSERT INTO plyr_index.comment_records (record_uri, record_cid, owner_did, collection, rkey,
        \\  subject_uri, subject_cid, text, timestamp_ms, record_created_at, deleted, commit_cid, commit_rev, indexed_at_us)
        \\ VALUES
        \\  ('at://did:plc:fan/fm.plyr.dev.comment/a', $1, 'did:plc:fan', 'fm.plyr.dev.comment', 'a',
        \\   'at://did:plc:artist/fm.plyr.dev.track/song', $1, 'that bass', 52000, '2026-01-08T00:00:00Z', false, $2, $3, $4),
        \\  ('at://did:plc:artist/fm.plyr.dev.comment/mine', $1, 'did:plc:artist', 'fm.plyr.dev.comment', 'mine',
        \\   'at://did:plc:artist/fm.plyr.dev.track/song', $1, 'thanks', 0, '2026-01-09T00:00:00Z', false, $2, $3, $4),
        \\  ('at://did:plc:gone/fm.plyr.dev.comment/b', $1, 'did:plc:gone', 'fm.plyr.dev.comment', 'b',
        \\   'at://did:plc:artist/fm.plyr.dev.track/song', $1, 'unseen', 0, '2026-01-09T00:00:00Z', false, $2, $3, $4)
    , .{ cid, commit, rev, late });

    // the deployed api role defaults to read-only transactions; the pool has
    // one connection, so this holds for every store call below
    _ = try pool.exec("SET default_transaction_read_only = on", .{});
    defer _ = pool.exec("SET default_transaction_read_only = off", .{}) catch null;
    var implementation: PostgresNotificationStore = .{ .pool = pool };
    const notifications = implementation.store();

    // the future-dated like sorts at its index time (2026-01-04), not 2999;
    // self-likes, self-features, unavailable likers, tombstones and private
    // tracks never appear
    const first = try notifications.list(a, .{ .recipient_did = me, .collections = collections, .limit = 10, .before = null });
    const all = first.items;
    try std.testing.expectEqual(@as(?i64, null), first.seen_at_us);
    try std.testing.expectEqual(@as(usize, 3), all.len);
    try std.testing.expectEqual(store_module.Reason.like, all[0].reason);
    try std.testing.expectEqualStrings("at://did:plc:peer/fm.plyr.dev.like/future", all[0].uri);
    try std.testing.expectEqual(@as(i64, 1_767_484_800_000_000), all[0].sort_at_us);
    try std.testing.expectEqualStrings("2999-01-01T00:00:00Z", all[0].created_at);
    try std.testing.expectEqual(store_module.Reason.feature, all[1].reason);
    try std.testing.expectEqualStrings("at://did:plc:peer/fm.plyr.dev.track/collab", all[1].subject_uri);
    try std.testing.expectEqualStrings("Collab", all[1].subject_title);
    try std.testing.expectEqual(store_module.Reason.like, all[2].reason);
    try std.testing.expectEqualStrings("did:plc:fan", all[2].author.did);
    try std.testing.expectEqualStrings("fan.example", all[2].author.handle.?);
    try std.testing.expectEqualStrings("https://cdn.example/fan.jpg", all[2].author.avatar.?);
    try std.testing.expectEqualStrings("Song", all[2].subject_title);
    try std.testing.expect(all[1].author.handle == null);

    // keyset paging walks the same order without repeats
    const page = (try notifications.list(a, .{ .recipient_did = me, .collections = collections, .limit = 1, .before = .{
        .created_at_us = all[0].sort_at_us,
        .at_uri = all[0].uri,
    } })).items;
    try std.testing.expectEqual(@as(usize, 1), page.len);
    try std.testing.expectEqualStrings(all[1].uri, page[0].uri);

    try std.testing.expectEqual(@as(i64, 3), try notifications.countUnread(me, collections));
    try std.testing.expectEqual(all[1].sort_at_us, try notifications.markSeen(me, "2026-01-03T00:00:00Z"));
    try std.testing.expectEqual(@as(i64, 1), try notifications.countUnread(me, collections));
    // the watermark never moves backwards
    try std.testing.expectEqual(all[1].sort_at_us, try notifications.markSeen(me, "2026-01-02T00:00:00.000Z"));
    // nor past now: a far-future watermark would hide what arrives later
    const now_us = std.Io.Timestamp.now(io, .real).toMicroseconds();
    const clamped = try notifications.markSeen("did:plc:fan", "2999-01-01T00:00:00Z");
    try std.testing.expect(clamped <= now_us + std.time.us_per_min and clamped >= now_us - std.time.us_per_min);
    // an empty page still says how far the account has read
    const nothing = try notifications.list(a, .{ .recipient_did = "did:plc:fan", .collections = collections, .limit = 10, .before = null });
    try std.testing.expectEqual(@as(usize, 0), nothing.items.len);
    try std.testing.expectEqual(@as(?i64, clamped), nothing.seen_at_us);

    // the comment was there all along, and counts once the artist takes comments
    _ = try pool.exec("SET default_transaction_read_only = off", .{});
    _ = try pool.exec("INSERT INTO plyr_account.preferences VALUES ('did:plc:artist', '{\"allowComments\": true}')", .{});
    const opened = try notifications.list(a, .{ .recipient_did = me, .collections = collections, .limit = 10, .before = null });
    const open = opened.items;
    try std.testing.expectEqual(@as(?i64, all[1].sort_at_us), opened.seen_at_us);
    try std.testing.expectEqual(@as(usize, 4), open.len);
    try std.testing.expectEqual(store_module.Reason.comment, open[0].reason);
    try std.testing.expectEqualStrings("at://did:plc:artist/fm.plyr.dev.track/song", open[0].subject_uri);
    try std.testing.expectEqualStrings("that bass", open[0].comment.?.text);
    try std.testing.expectEqual(@as(i64, 52_000), open[0].comment.?.timestamp_ms);
    try std.testing.expect(open[1].comment == null);
    try std.testing.expectEqual(@as(i64, 2), try notifications.countUnread(me, collections));
    const after = (try notifications.list(a, .{ .recipient_did = me, .collections = collections, .limit = 1, .before = .{
        .created_at_us = open[0].sort_at_us,
        .at_uri = open[0].uri,
    } })).items;
    try std.testing.expectEqualStrings(open[1].uri, after[0].uri);

    // the list follows its records: unlike, a track that drops the feature, a
    // repository cleared and read again, and a fresh fill all agree
    _ = try pool.exec("CREATE TEMP TABLE kept AS TABLE plyr_index.notifications", .{});
    _ = try pool.exec("CREATE TEMP TABLE liked AS TABLE plyr_index.like_records", .{});
    _ = try pool.exec("DELETE FROM plyr_index.like_records", .{});
    _ = try pool.exec("UPDATE plyr_index.track_records SET featured_dids = '{}' WHERE rkey = 'collab'", .{});
    const fewer = (try notifications.list(a, .{ .recipient_did = me, .collections = collections, .limit = 10, .before = null })).items;
    try std.testing.expectEqual(@as(usize, 1), fewer.len);
    try std.testing.expectEqual(store_module.Reason.comment, fewer[0].reason);
    _ = try pool.exec("INSERT INTO plyr_index.like_records SELECT * FROM liked", .{});
    _ = try pool.exec("UPDATE plyr_index.track_records SET featured_dids = ARRAY['did:plc:artist'] WHERE rkey = 'collab'", .{});
    try expectSame(pool);
    _ = try pool.exec("UPDATE plyr_index.like_records SET deleted = true, record_cid = NULL, subject_uri = NULL, subject_cid = NULL, record_created_at = NULL", .{});
    _ = try pool.exec("DELETE FROM kept WHERE reason = 'like'", .{});
    try expectSame(pool);

    // a share by someone with nothing here shows, with where it was made; one
    // by an account known to be off doesn't
    _ = try pool.exec(
        \\INSERT INTO plyr_index.share_records (record_uri, subject_uri, owner_did, record_cid, app, text, url, record_created_at, sort_at_us) VALUES
        \\  ('at://did:plc:stranger/pub.a.post/1', 'at://did:plc:artist/fm.plyr.dev.track/song', 'did:plc:stranger', $1, 'pub.a', 'on repeat', 'https://a.example/1', '2026-02-01T00:00:00Z', 1769904000000000),
        \\  ('at://did:plc:gone/pub.a.post/2', 'at://did:plc:artist/fm.plyr.dev.track/song', 'did:plc:gone', $1, 'pub.a', NULL, NULL, '2026-02-02T00:00:00Z', 1769990400000000)
    , .{cid});
    const shared = (try notifications.list(a, .{ .recipient_did = me, .collections = collections, .limit = 1, .before = null })).items[0];
    try std.testing.expectEqual(store_module.Reason.share, shared.reason);
    try std.testing.expectEqualStrings("at://did:plc:stranger/pub.a.post/1", shared.uri);
    try std.testing.expectEqualStrings(cid, shared.cid);
    try std.testing.expectEqualStrings("2026-02-01T00:00:00Z", shared.created_at);
    try std.testing.expectEqualStrings("pub.a", shared.share.?.app);
    try std.testing.expectEqualStrings("on repeat", shared.share.?.text.?);
    try std.testing.expectEqualStrings("https://a.example/1", shared.share.?.url.?);
}

fn expectSame(pool: *pg.Pool) !void {
    var row = (try pool.row(
        \\SELECT count(*)::bigint FROM (
        \\  (TABLE plyr_index.notifications EXCEPT TABLE kept)
        \\  UNION ALL (TABLE kept EXCEPT TABLE plyr_index.notifications)) AS differs
    , .{})).?;
    defer row.deinit() catch {};
    try std.testing.expectEqual(@as(i64, 0), try row.get(i64, 0));
}
