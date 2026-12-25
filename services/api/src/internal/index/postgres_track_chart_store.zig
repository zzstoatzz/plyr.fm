//! Ranked public tracks from authenticated, currently available like records.

const std = @import("std");
const pg = @import("pg");
const composed = @import("postgres_composed_track_store.zig");
const track_chart = @import("../domain/track_chart.zig");
const store_module = @import("track_chart_store.zig");
const tag_filter = @import("../domain/tag_filter.zig");
const like_weight = @import("like_weight_sql.zig");

const TrackChartStore = store_module.TrackChartStore;

pub const PostgresTrackChartStore = struct {
    pool: *pg.Pool,

    pub fn store(self: *PostgresTrackChartStore) TrackChartStore {
        return .{ .context = self, .list_fn = listOpaque };
    }

    fn listOpaque(
        context: *anyopaque,
        allocator: std.mem.Allocator,
        request: store_module.Request,
    ) TrackChartStore.Error![]track_chart.Entry {
        const self: *PostgresTrackChartStore = @ptrCast(@alignCast(context));
        const conn = self.pool.acquire() catch return error.IndexUnavailable;
        defer self.pool.release(conn);
        var result = conn.query(chart_query, .{
            request.track_collection,
            request.profile_collection,
            request.like_collection,
            request.since_us,
            @as(i64, @intCast(request.limit)),
            if (request.exclude_ai_artists) tag_filter.defaults else &[_][]const u8{},
        }) catch |err| {
            if (conn.err) |pg_err|
                std.log.err("track chart query failed: {}: {s}", .{ err, pg_err.message })
            else
                std.log.err("track chart query failed: {}", .{err});
            return error.IndexUnavailable;
        };
        defer result.deinit();

        var entries: std.ArrayList(track_chart.Entry) = .empty;
        errdefer entries.deinit(allocator);
        while (result.next() catch return error.IndexUnavailable) |row| {
            const value = composed.decodeRow(allocator, row) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => return error.CorruptProjection,
            };
            const period_count = row.get(i64, composed.projected_column_count) catch return error.CorruptProjection;
            const all_time_count = row.get(i64, composed.projected_column_count + 1) catch return error.CorruptProjection;
            if (period_count <= 0 or all_time_count < period_count)
                return error.CorruptProjection;
            entries.append(allocator, .{
                .rank = entries.items.len + 1,
                .period_like_count = period_count,
                .all_time_like_count = all_time_count,
                .track = value,
            }) catch return error.OutOfMemory;
        }
        return entries.toOwnedSlice(allocator) catch return error.OutOfMemory;
    }
};

/// With AI tags in $6, drops every artist who tagged any of their tracks with
/// one (verified or legacy tags) or carries the operator `ai` account label.
/// The sets are uncorrelated so Postgres builds each once per query.
const ai_artist_filter =
    \\  AND (cardinality($6::text[]) = 0 OR (
    \\    v.owner_did NOT IN (
    \\      SELECT own.owner_did FROM plyr_index.track_records AS own
    \\      JOIN plyr_index.track_tag_records AS tags
    \\        ON tags.record_uri = own.record_uri AND tags.record_cid = own.record_cid
    \\      WHERE NOT own.deleted AND own.collection = $1
    \\        AND tags.tags_present AND tags.tags && plyr_index.normalize_track_tags($6::text[])
    \\    )
    \\    AND v.owner_did NOT IN (
    \\      SELECT own.owner_did FROM plyr_index.track_records AS own
    \\      JOIN plyr_index.legacy_track_tags AS annotation
    \\        ON annotation.record_uri = own.record_uri
    \\      JOIN plyr_index.track_tag_records AS observed
    \\        ON observed.record_uri = annotation.record_uri AND NOT observed.tags_present
    \\      WHERE NOT own.deleted AND own.collection = $1
    \\        AND annotation.tag = ANY(plyr_index.normalize_track_tags($6::text[]))
    \\    )
    \\    AND v.owner_did NOT IN (
    \\      SELECT owner_did FROM plyr_index.account_label_policies
    \\      WHERE operator_labels ? 'ai'
    \\        AND (expires_at_us IS NULL OR expires_at_us > (extract(epoch FROM statement_timestamp()) * 1000000)::bigint)
    \\    )
    \\  ))
;

// Ranked by weighted likes (see like_weight_sql.zig), so one person liking
// the whole catalog can't flatten the chart; ties fall to the raw counts.
// Scores are rounded because adding fractions in another order changes the
// last digit, which would settle ties by chance.
//
// The page walks tracks from the top score down, looking each one up, and
// stops at the limit. OFFSET 0 keeps Postgres from turning that into a join:
// it takes the listing rules to leave one track when they leave nearly all,
// and then compares every track with every liked track (38 s at 15,000).
const chart_query =
    \\WITH like_days AS MATERIALIZED (
++ like_weight.overBudgetDays("$3", "$4::bigint") ++ "\n" ++
    \\),
    \\weighted_likes AS MATERIALIZED (
    \\  SELECT likes.owner_did, likes.subject_uri,
++ "    max(" ++ like_weight.weight("like_days") ++ ") AS weight\n" ++
    \\  FROM plyr_index.like_records AS likes
++ "\n  " ++ like_weight.joinDay("like_days", "likes.owner_did", like_weight.datedUs("likes")) ++ "\n" ++
    \\  JOIN plyr_index.account_availability AS liker_account
    \\    ON liker_account.repo_did = likes.owner_did AND liker_account.available
    \\  WHERE likes.collection = $3 AND NOT likes.deleted AND likes.record_created_at_us IS NOT NULL
++ "\n    AND ($4::bigint IS NULL OR " ++ like_weight.datedUs("likes") ++ " >= $4::bigint)\n" ++
    \\  GROUP BY likes.owner_did, likes.subject_uri
    \\),
    \\period_likes AS MATERIALIZED (
    \\  SELECT subject_uri, count(*)::bigint AS like_count, round(sum(weight)::numeric, 6) AS score
    \\  FROM weighted_likes GROUP BY subject_uri
    \\),
    \\ranked_likes AS MATERIALIZED (
    \\  SELECT counts.subject_uri AS record_uri,
    \\    CASE WHEN $4::bigint IS NULL THEN counts.like_count
    \\      ELSE COALESCE(period_likes.like_count, 0) END AS period_like_count,
    \\    counts.like_count AS all_time_like_count,
    \\    COALESCE(period_likes.score, 0) AS score
    \\  FROM plyr_index.track_like_counts AS counts
    \\  LEFT JOIN period_likes
    \\    ON period_likes.subject_uri = counts.subject_uri
    \\  WHERE counts.collection = $3
    \\),
    \\page AS MATERIALIZED (
    \\  SELECT ranked.*
    \\  FROM (
    \\    SELECT * FROM ranked_likes WHERE period_like_count > 0
    \\    ORDER BY score DESC, period_like_count DESC, all_time_like_count DESC, record_uri ASC
    \\  ) AS ranked
    \\  CROSS JOIN LATERAL (
    \\    SELECT 1
++ "\n" ++ composed.page_from ++ "\n" ++
    \\WHERE v.record_uri = ranked.record_uri
++ "\n" ++ composed.discovery_policy ++ "\n" ++ ai_artist_filter ++ "\n" ++
    \\    OFFSET 0
    \\  ) AS listed
    \\ORDER BY ranked.score DESC, ranked.period_like_count DESC, ranked.all_time_like_count DESC, ranked.record_uri ASC
    \\LIMIT $5::bigint
    \\)
    \\SELECT
++ composed.projected_columns ++
    \\, page.period_like_count,
    \\  page.all_time_like_count
    \\FROM page
    \\JOIN plyr_index.track_records AS v ON v.record_uri = page.record_uri
++ "\n" ++ composed.projected_joins ++ "\n" ++
    \\ORDER BY page.score DESC, page.period_like_count DESC, page.all_time_like_count DESC, v.record_uri ASC
;

/// Test helper for the composed PostgreSQL test, whose fixture has an artist
/// with a liked public track: the artist of the week never lands on an AI
/// artist, while the plain chart keeps them.
pub fn expectAiArtistsLeftOut(pool: *pg.Pool, a: std.mem.Allocator, artist: []const u8, record_uri: []const u8) !void {
    var chart: PostgresTrackChartStore = .{ .pool = pool };
    const filtered: store_module.Request = .{
        .track_collection = "fm.plyr.dev.track",
        .profile_collection = "fm.plyr.dev.actor.profile",
        .like_collection = "fm.plyr.dev.like",
        .since_us = null,
        .limit = 10,
        .exclude_ai_artists = true,
    };
    var plain = filtered;
    plain.exclude_ai_artists = false;
    try std.testing.expect((try chart.store().list(a, filtered)).len > 0);

    _ = try pool.exec("INSERT INTO plyr_index.account_label_policies VALUES ($1, '[\"ai\"]', 1, NULL)", .{artist});
    try std.testing.expectEqual(@as(usize, 0), (try chart.store().list(a, filtered)).len);
    try std.testing.expect((try chart.store().list(a, plain)).len > 0);
    _ = try pool.exec("UPDATE plyr_index.account_label_policies SET expires_at_us = 1 WHERE owner_did = $1", .{artist});
    try std.testing.expect((try chart.store().list(a, filtered)).len > 0);
    _ = try pool.exec("DELETE FROM plyr_index.account_label_policies WHERE owner_did = $1", .{artist});

    _ = try pool.exec("CREATE TABLE plyr_index.saved_chart_tags AS SELECT * FROM plyr_index.track_tag_records WHERE record_uri=$1", .{record_uri});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.track_tag_records(record_uri, record_cid, tags, tags_present)
        \\SELECT record_uri, record_cid, ARRAY['ai'], true FROM plyr_index.track_records WHERE record_uri=$1
        \\ON CONFLICT (record_uri) DO UPDATE SET record_cid=EXCLUDED.record_cid, tags=EXCLUDED.tags, tags_present=true
    , .{record_uri});
    try std.testing.expectEqual(@as(usize, 0), (try chart.store().list(a, filtered)).len);
    try std.testing.expect((try chart.store().list(a, plain)).len > 0);
    _ = try pool.exec("DELETE FROM plyr_index.track_tag_records WHERE record_uri=$1", .{record_uri});
    _ = try pool.exec("INSERT INTO plyr_index.track_tag_records SELECT * FROM plyr_index.saved_chart_tags", .{});
    _ = try pool.exec("DROP TABLE plyr_index.saved_chart_tags", .{});
    try std.testing.expect((try chart.store().list(a, filtered)).len > 0);
}

/// Test helper for the composed PostgreSQL test: `quiet` has one like from a
/// fan; `bulked` has two, from accounts that each liked 90 things that day.
/// Raw counts would put `bulked` first; weighted likes put `quiet` first.
pub fn expectBulkLikesWeighed(pool: *pg.Pool, a: std.mem.Allocator, quiet: []const u8, bulked: []const u8) !void {
    const day_us: i64 = 1_798_848_000_000_000; // 2027-01-02T00:00:00Z
    _ = try pool.exec(
        \\INSERT INTO plyr_index.account_availability
        \\SELECT (jsonb_populate_record(NULL::plyr_index.account_availability, to_jsonb(known) || jsonb_build_object('repo_did', did))).*
        \\FROM plyr_index.account_availability AS known,
        \\  unnest(ARRAY['did:plc:fan', 'did:plc:bulkone', 'did:plc:bulktwo']) AS did
        \\WHERE known.repo_did = 'did:plc:artist'
    , .{});
    const like_sql =
        \\INSERT INTO plyr_index.like_records (record_uri, record_cid, owner_did, collection, rkey, subject_uri,
        \\  subject_cid, record_created_at, deleted, commit_cid, commit_rev, indexed_at_us, record_created_at_us)
        \\SELECT 'at://' || $1 || '/fm.plyr.dev.like/' || n, 'cid', $1, 'fm.plyr.dev.like', n::text,
        \\  CASE WHEN n = 0 THEN $2 ELSE 'at://did:plc:elsewhere/fm.plyr.dev.track/' || n END,
        \\  'cid', to_char(to_timestamp(($4::bigint + n) / 1000000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        \\  false, 'commit', 'rev', $4::bigint + n, $4::bigint + n
        \\FROM generate_series(0, $3::int - 1) AS n
    ;
    _ = try pool.exec(like_sql, .{ "did:plc:fan", quiet, @as(i32, 1), day_us });
    _ = try pool.exec(like_sql, .{ "did:plc:bulkone", bulked, @as(i32, 90), day_us });
    _ = try pool.exec(like_sql, .{ "did:plc:bulktwo", bulked, @as(i32, 90), day_us });
    defer {
        _ = pool.exec("DELETE FROM plyr_index.like_records WHERE owner_did IN ('did:plc:fan', 'did:plc:bulkone', 'did:plc:bulktwo')", .{}) catch {};
        _ = pool.exec("DELETE FROM plyr_index.account_availability WHERE repo_did IN ('did:plc:fan', 'did:plc:bulkone', 'did:plc:bulktwo')", .{}) catch {};
    }

    var chart: PostgresTrackChartStore = .{ .pool = pool };
    const entries = try chart.store().list(a, .{
        .track_collection = "fm.plyr.dev.track",
        .profile_collection = "fm.plyr.dev.actor.profile",
        .like_collection = "fm.plyr.dev.like",
        .since_us = day_us,
        .limit = 10,
        .exclude_ai_artists = false,
    });
    try std.testing.expectEqual(@as(usize, 2), entries.len);
    try std.testing.expectEqualStrings(quiet, entries[0].track.record.uri);
    try std.testing.expectEqual(@as(i64, 1), entries[0].period_like_count);
    try std.testing.expectEqualStrings(bulked, entries[1].track.record.uri);
    try std.testing.expectEqual(@as(i64, 2), entries[1].period_like_count);
}
