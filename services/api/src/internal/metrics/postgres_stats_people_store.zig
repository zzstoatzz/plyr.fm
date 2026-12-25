//! The stats page's people: who liked which tracks and who added which tracks
//! to playlists in one range, for everyone or one artist's tracks. PostgreSQL
//! builds the JSON; everyone's view of each range is cached for a minute.
//!
//! Likes are dated by their own createdAt, never later than now nor earlier
//! than the track, and count once per person per track. Most liked ranks by
//! weighted likes (index/like_weight_sql.zig). Playlist adds are dated by
//! `list_member_adds`, which stamps when each track first showed up in each
//! playlist; a track taken out of a playlist stops counting.
//!
//! Totals and bars count at most `daily_most` likes and as many playlist adds
//! from one person in a UTC day, so one spree can't bury everyone else; the
//! response says how many were left out, and a person's own tallies stay whole.

const std = @import("std");
const check_accounts = @import("../index/check_accounts.zig");
const like_weight = @import("../index/like_weight_sql.zig");
const pg = @import("pg");
const query_pairs = @import("../http/query.zig");
const public_media = @import("../delivery/public_media.zig");

pub const Range = enum {
    week,
    month,
    year,
    all,

    fn days(self: Range) ?i32 {
        return switch (self) {
            .week => 7,
            .month => 30,
            .year => 365,
            .all => null,
        };
    }

    /// Days for the short ranges, weeks for the long ones. Both are whole
    /// multiples of the overview's play bars and share their origin, so a
    /// client can fold the overview's plays into these bars.
    fn bucketHours(self: Range) i32 {
        return switch (self) {
            .week, .month => 24,
            .year, .all => 168,
        };
    }
};

pub const Query = struct {
    range: Range = .month,
    /// only this artist's tracks
    artist: ?[]const u8 = null,

    /// `range` (one of the four names, month when absent) and an optional
    /// `artist` DID.
    pub fn parse(allocator: std.mem.Allocator, target: []const u8) !Query {
        var pairs = query_pairs.Iterator.init(allocator, target);
        var range: ?Range = null;
        var artist: ?[]const u8 = null;
        while (try pairs.next()) |pair| {
            if (std.mem.eql(u8, pair.name, "range") and range == null) {
                range = std.meta.stringToEnum(Range, pair.value) orelse return error.InvalidQuery;
            } else if (std.mem.eql(u8, pair.name, "artist") and artist == null) {
                if (!isDid(pair.value)) return error.InvalidQuery;
                artist = pair.value;
            } else return error.InvalidQuery;
        }
        return .{ .range = range orelse .month, .artist = artist };
    }
};

fn isDid(value: []const u8) bool {
    if (value.len > 2048 or !std.mem.startsWith(u8, value, "did:")) return false;
    const rest = value[4..];
    const colon = std.mem.findScalar(u8, rest, ':') orelse return false;
    if (colon == 0 or colon + 1 == rest.len) return false;
    for (rest) |c| switch (c) {
        'a'...'z', 'A'...'Z', '0'...'9', '.', '_', '-', ':', '%' => {},
        else => return false,
    };
    return true;
}

pub const Error = error{ MetricsUnavailable, CorruptMetrics, OutOfMemory };

/// The JSON with every cover and avatar at the address plyr serves it from
/// (a PDS `getBlob` cover goes through next's image worker), as tracks are.
fn withServedImages(allocator: std.mem.Allocator, text: []const u8) Error![]u8 {
    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var root = std.json.parseFromSliceLeaky(std.json.Value, a, text, .{}) catch return error.CorruptMetrics;
    if (root != .object) return error.CorruptMetrics;
    for ([_][2][]const u8{ .{ "track_info", "image" }, .{ "profiles", "avatar" } }) |field| {
        const map = root.object.getPtr(field[0]) orelse continue;
        if (map.* != .object) return error.CorruptMetrics;
        for (map.object.values()) |*entry| {
            if (entry.* != .object) return error.CorruptMetrics;
            const image = entry.object.getPtr(field[1]) orelse continue;
            if (image.* == .string) image.* = .{ .string = try public_media.canonicalImage(a, image.string) };
        }
    }
    return std.json.Stringify.valueAlloc(allocator, root, .{}) catch return error.OutOfMemory;
}

const Cached = struct { json: []u8, refreshed_ns: i96 };

pub const PostgresStatsPeopleStore = struct {
    pool: *pg.Pool,
    io: std.Io,
    collection: []const u8,
    like_collection: []const u8,
    list_collection: []const u8,
    profile_collection: []const u8,
    /// owns the cached JSON; a refresh frees the snapshot it replaces
    cache_allocator: std.mem.Allocator = std.heap.smp_allocator,
    mutex: std.Io.Mutex = .init,
    cached: [4]?Cached = .{ null, null, null, null },

    /// The people view as JSON, copied into `allocator`. One artist's view is
    /// read fresh each time; everyone's is cached per range.
    pub fn get(self: *PostgresStatsPeopleStore, allocator: std.mem.Allocator, query: Query) Error![]const u8 {
        if (query.artist != null) return self.read(allocator, query);
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        const slot = &self.cached[@backingInt(query.range)];
        const now = std.Io.Timestamp.now(self.io, .awake).nanoseconds;
        if (slot.*) |value| {
            if (now - value.refreshed_ns < 60 * std.time.ns_per_s) return allocator.dupe(u8, value.json);
        }
        const owned = try self.read(self.cache_allocator, query);
        errdefer self.cache_allocator.free(owned);
        const copy = try allocator.dupe(u8, owned);
        if (slot.*) |old| self.cache_allocator.free(old.json);
        slot.* = .{ .json = @constCast(owned), .refreshed_ns = now };
        return copy;
    }

    fn read(self: *PostgresStatsPeopleStore, allocator: std.mem.Allocator, query: Query) Error![]const u8 {
        var row = (self.pool.row(sql, .{
            self.collection,
            query.range.days(),
            query.range.bucketHours(),
            self.like_collection,
            query.artist,
            self.list_collection,
            @tagName(query.range),
            self.profile_collection,
        }) catch |err| {
            std.log.err("stats people query failed: {}", .{err});
            return error.MetricsUnavailable;
        }) orelse return error.CorruptMetrics;
        var active = true;
        defer if (active) {
            row.deinit() catch row.result.deinit();
        };
        const text = row.get([]const u8, 0) catch return error.CorruptMetrics;
        const owned = try withServedImages(allocator, text);
        errdefer allocator.free(owned);
        active = false;
        row.deinit() catch {
            row.result.deinit();
            return error.MetricsUnavailable;
        };
        return owned;
    }

    pub fn deinit(self: *PostgresStatsPeopleStore) void {
        for (&self.cached) |*slot| {
            if (slot.*) |value| self.cache_allocator.free(value.json);
            slot.* = null;
        }
    }
};

/// an account's photo, from identity `a` and profile record `pr`
const avatar = "CASE WHEN a.did IS NULL THEN NULLIF(pr.avatar, '') WHEN a.avatar_url IS NOT NULL AND pr.avatar LIKE 'https://cdn.bsky.app/img/avatar/plain/%' THEN a.avatar_url ELSE COALESCE(NULLIF(pr.avatar, ''), a.avatar_url) END";

// $1 track collection, $2 range length in days (NULL = all time), $3 hours
// per bar, $4 like collection, $5 artist DID (NULL = everyone), $6 list
// collection, $7 range name, $8 profile collection.
// Listed tracks are the ones getStats counts: available, discoverable, not
// removed. People are available accounts other than the live-check ones;
// playlists are live, owned by such an account and not removed.
const sql =
    \\WITH listed AS (
    \\  SELECT v.record_uri, v.owner_did, v.title, v.artist_name, v.image_url,
    \\    to_timestamp(COALESCE(v.record_created_at_us, 0) / 1000000.0) AS created_at
    \\  FROM plyr_index.track_records AS v
    \\  JOIN plyr_index.account_availability AS aa ON aa.repo_did = v.owner_did AND aa.available
    \\  LEFT JOIN plyr_index.track_policies AS pol ON pol.record_uri = v.record_uri
    \\  WHERE v.collection = $1 AND NOT v.deleted AND ($5::text IS NULL OR v.owner_did = $5::text)
++ check_accounts.excluded("v.owner_did") ++ "\n" ++
    \\    AND v.support_gate_type IS NULL
    \\    AND COALESCE(pol.visibility, 'public') IN ('public', 'supporters')
    \\    AND pol.moderation_decision IS DISTINCT FROM 'exclude'
    \\    AND (pol.moderation_decision IS NOT DISTINCT FROM 'allow' OR NOT (
    \\      v.self_labels && ARRAY['copyright-violation']::text[]
    \\      OR COALESCE(pol.operator_labels, '[]'::jsonb) ?| ARRAY['copyright-violation']))
    \\),
    \\bar AS (
    \\  SELECT make_interval(hours => $3::int) AS width, timestamptz '2000-01-01 00:00+00' AS origin
    \\),
    \\bounds AS (
    \\  SELECT e.end_at, date_bin(e.width, e.end_at - make_interval(days => $2::int), e.origin) AS start_at, now() AS now_at
    \\  FROM (SELECT date_bin(width, now(), origin) + width AS end_at, width, origin FROM bar) AS e
    \\),
    \\likes AS (
    \\  SELECT DISTINCT ON (k.owner_did, k.subject_uri) k.owner_did AS did, k.subject_uri AS uri,
    \\    GREATEST(to_timestamp(k.record_created_at_us / 1000000.0), l.created_at) AS at,
++ "    " ++ like_weight.datedUs("k") ++ " AS dated_us\n" ++
    \\  FROM plyr_index.like_records AS k
    \\  JOIN listed AS l ON l.record_uri = k.subject_uri
    \\  JOIN plyr_index.account_availability AS liker ON liker.repo_did = k.owner_did AND liker.available
    \\  WHERE k.collection = $4 AND NOT k.deleted AND k.record_created_at_us IS NOT NULL
    \\    AND to_timestamp(k.record_created_at_us / 1000000.0) <= (SELECT now_at FROM bounds)
++ check_accounts.excluded("k.owner_did") ++ "\n" ++
    \\  ORDER BY k.owner_did, k.subject_uri, k.record_created_at_us
    \\),
    \\playlists AS (
    \\  SELECT r.record_uri AS uri, r.owner_did AS did, r.name,
    \\    to_timestamp(COALESCE(r.record_created_at_us, r.indexed_at_us) / 1000000.0) AS created
    \\  FROM plyr_index.list_records AS r
    \\  JOIN plyr_index.account_availability AS owner ON owner.repo_did = r.owner_did AND owner.available
    \\  LEFT JOIN plyr_index.list_policies AS lp ON lp.record_uri = r.record_uri
    \\  WHERE r.collection = $6 AND NOT r.deleted AND r.list_type = 'playlist'
    \\    AND lp.moderation_decision IS DISTINCT FROM 'exclude'
++ check_accounts.excluded("r.owner_did") ++ "\n" ++
    \\),
    \\adds AS (
    \\  SELECT DISTINCT m.list_uri, m.track_uri AS uri, p.did, GREATEST(to_timestamp(a.added_at_us / 1000000.0), l.created_at) AS at
    \\  FROM plyr_index.list_members AS m
    \\  JOIN playlists AS p ON p.uri = m.list_uri
    \\  JOIN listed AS l ON l.record_uri = m.track_uri
    \\  JOIN plyr_index.list_member_adds AS a ON a.list_uri = m.list_uri AND a.track_uri = m.track_uri
    \\  WHERE to_timestamp(a.added_at_us / 1000000.0) <= (SELECT now_at FROM bounds)
    \\),
    \\in_likes AS (
    \\  SELECT * FROM likes WHERE $2::int IS NULL OR at >= (SELECT start_at FROM bounds)
    \\),
    \\like_days AS MATERIALIZED (
++ like_weight.overBudgetDays("$4", "(SELECT min(dated_us) FROM in_likes)") ++ "\n" ++
    \\),
    \\in_adds AS (
    \\  SELECT * FROM adds WHERE $2::int IS NULL OR at >= (SELECT start_at FROM bounds)
    \\),
    \\first_at AS (
    \\  SELECT COALESCE(date_bin(width, (SELECT start_at FROM bounds), origin),
    \\    date_bin(width, LEAST((SELECT min(at) FROM likes), (SELECT min(at) FROM adds)), origin),
    \\    (SELECT end_at FROM bounds) - width) AS at
    \\  FROM bar
    \\),
    \\acts AS (
    \\  SELECT did, uri, true AS liked, NULL::text AS list_uri, at FROM in_likes
    \\  UNION ALL
    \\  SELECT did, uri, false, list_uri, at FROM in_adds
    \\),
    \\events AS (
    \\  SELECT date_bin(width, a.at, origin) AS start, a.did, a.uri, a.liked, a.list_uri, a.at,
    \\    count(*) OVER spree AS that_day,
++ "\n    row_number() OVER (spree ORDER BY a.at, a.uri, a.list_uri) <= " ++ like_weight.daily_most ++ " AS counted\n" ++
    \\  FROM acts AS a, bar
    \\  WINDOW spree AS (PARTITION BY a.did, a.liked, date_trunc('day', a.at, 'UTC'))
    \\),
    \\bins AS (
    \\  SELECT start, count(*) FILTER (WHERE liked)::bigint AS likes, count(*) FILTER (WHERE NOT liked)::bigint AS adds
    \\  FROM events WHERE counted GROUP BY start
    \\),
    \\totals AS (
    \\  SELECT count(*) FILTER (WHERE liked AND counted)::bigint AS likes, count(*) FILTER (WHERE NOT liked AND counted)::bigint AS adds,
    \\    count(*) FILTER (WHERE liked AND NOT counted)::bigint AS likes_over, count(*) FILTER (WHERE NOT liked AND NOT counted)::bigint AS adds_over,
    \\    count(DISTINCT did) FILTER (WHERE liked AND NOT counted)::bigint AS likers_over,
    \\    count(DISTINCT did) FILTER (WHERE NOT liked AND NOT counted)::bigint AS adders_over
    \\  FROM events
    \\),
    \\bin_top AS (
    \\  SELECT DISTINCT ON (e.start) e.start, e.uri
    \\  FROM (SELECT start, uri, count(*) AS n FROM events GROUP BY 1, 2) AS e
    \\  JOIN listed AS l ON l.record_uri = e.uri
    \\  ORDER BY e.start, (l.image_url IS NOT NULL) DESC, e.n DESC, e.uri
    \\),
    \\bin_people AS (
    \\  SELECT * FROM (
    \\    SELECT start, did, count(*) FILTER (WHERE liked)::bigint AS likes, count(*) FILTER (WHERE NOT liked)::bigint AS adds,
    \\      count(*) FILTER (WHERE liked AND counted)::bigint AS counted_likes, count(*) FILTER (WHERE NOT liked AND counted)::bigint AS counted_adds,
    \\      COALESCE((array_agg(uri ORDER BY at DESC, uri) FILTER (WHERE liked))[1:5], '{}') AS liked,
    \\      COALESCE((array_agg(uri ORDER BY at DESC, uri) FILTER (WHERE NOT liked))[1:5], '{}') AS added,
    \\      row_number() OVER (PARTITION BY start ORDER BY count(*) DESC, did) AS place
    \\    FROM events GROUP BY start, did
    \\  ) AS ranked WHERE place <= 6
    \\),
    \\bin_lists AS (
    \\  SELECT e.start, e.did, e.list_uri, count(*)::bigint AS tracks
    \\  FROM events AS e JOIN bin_people AS b ON b.start = e.start AND b.did = e.did
    \\  WHERE NOT e.liked GROUP BY 1, 2, 3
    \\),
    \\series AS (
    \\  SELECT g.start, COALESCE(b.likes, 0)::bigint AS likes, COALESCE(b.adds, 0)::bigint AS adds, t.uri AS top
    \\  FROM (SELECT generate_series((SELECT at FROM first_at), (SELECT end_at FROM bounds) - width, width) AS start FROM bar) AS g
    \\  LEFT JOIN bins AS b ON b.start = g.start
    \\  LEFT JOIN bin_top AS t ON t.start = g.start
    \\),
    \\top_liked AS (
    \\  SELECT uri, count(*)::bigint AS likes, (array_agg(did ORDER BY at DESC, did))[1:5] AS likers, max(at) AS last_at
    \\  FROM in_likes AS k
++ "\n  " ++ like_weight.joinDay("like_days", "k.did", "k.dated_us") ++ "\n" ++
    \\  GROUP BY uri ORDER BY sum(
++ like_weight.weight("like_days") ++
    \\) DESC, likes DESC, last_at DESC, uri LIMIT 10
    \\),
    \\top_added AS (
    \\  SELECT uri, count(DISTINCT list_uri)::bigint AS lists,
    \\    (array_agg(DISTINCT list_uri))[1:3] AS list_uris, max(at) AS last_at
    \\  FROM events WHERE NOT liked GROUP BY uri ORDER BY sum(LEAST(1.0, 
++ like_weight.daily_budget ++
    \\ / that_day)) DESC, lists DESC, last_at DESC, uri LIMIT 10
    \\),
    \\new_playlists AS (
    \\  SELECT p.uri, p.did, p.name, p.created, count(DISTINCT m.track_uri)::bigint AS tracks,
    \\    (array_agg(m.track_uri ORDER BY (l.image_url IS NULL), m.position))[1] AS cover
    \\  FROM playlists AS p
    \\  JOIN plyr_index.list_members AS m ON m.list_uri = p.uri
    \\  JOIN listed AS l ON l.record_uri = m.track_uri
    \\  WHERE ($2::int IS NULL OR p.created >= (SELECT start_at FROM bounds)) AND p.created <= (SELECT now_at FROM bounds)
    \\  GROUP BY p.uri, p.did, p.name, p.created
    \\),
    \\shelf AS (
    \\  SELECT * FROM new_playlists ORDER BY created DESC, uri LIMIT 12
    \\),
    \\people AS (
    \\  SELECT did, count(*) FILTER (WHERE liked)::bigint AS likes, count(*) FILTER (WHERE NOT liked)::bigint AS adds,
    \\    COALESCE((array_agg(uri ORDER BY at DESC, uri) FILTER (WHERE liked))[1:6], '{}') AS liked, max(at) AS last_at
    \\  FROM events GROUP BY did ORDER BY count(*) DESC, last_at DESC, did LIMIT 10
    \\),
    \\people_made AS (
    \\  SELECT n.did, n.uri, n.name, n.created FROM new_playlists AS n JOIN people AS p ON p.did = n.did
    \\),
    \\ref_uris AS (
    \\  SELECT top AS uri FROM series WHERE top IS NOT NULL
    \\  UNION SELECT uri FROM top_liked
    \\  UNION SELECT uri FROM top_added
    \\  UNION SELECT unnest(liked) FROM bin_people
    \\  UNION SELECT unnest(added) FROM bin_people
    \\  UNION SELECT unnest(liked) FROM people
    \\  UNION SELECT cover FROM shelf
    \\),
    \\ref_lists AS (
    \\  SELECT list_uri AS uri FROM bin_lists
    \\  UNION SELECT unnest(list_uris) FROM top_added
    \\),
    \\ref_dids AS (
    \\  SELECT unnest(likers) AS did FROM top_liked
    \\  UNION SELECT did FROM bin_people
    \\  UNION SELECT did FROM people
    \\  UNION SELECT did FROM shelf
    \\)
    \\SELECT json_build_object(
    \\  'object', 'stats_people',
    \\  'range', $7::text,
    \\  'bucket_hours', $3::int,
    \\  'start', (SELECT at FROM first_at),
    \\  'end', (SELECT end_at FROM bounds),
    \\  'likes', (SELECT likes FROM totals),
    \\  'likers', (SELECT count(DISTINCT did) FROM in_likes)::bigint,
    \\  'added', (SELECT adds FROM totals),
    \\  'adders', (SELECT count(DISTINCT did) FROM in_adds)::bigint,
    \\  'lists', (SELECT count(DISTINCT list_uri) FROM in_adds)::bigint,
    \\  'new_playlists', (SELECT count(*) FROM new_playlists)::bigint,
    \\  'daily_most',
++ " " ++ like_weight.daily_most ++ ",\n" ++
    \\  'likes_over', (SELECT likes_over FROM totals),
    \\  'likers_over', (SELECT likers_over FROM totals),
    \\  'adds_over', (SELECT adds_over FROM totals),
    \\  'adders_over', (SELECT adders_over FROM totals),
    \\  'series', (SELECT COALESCE(json_agg(json_build_object(
    \\      'start', s.start, 'likes', s.likes, 'adds', s.adds, 'top', s.top,
    \\      'people', (SELECT COALESCE(json_agg(json_build_object(
    \\          'did', b.did, 'likes', b.likes, 'adds', b.adds, 'counted_likes', b.counted_likes, 'counted_adds', b.counted_adds, 'liked', b.liked, 'added', b.added,
    \\          'lists', (SELECT COALESCE(json_agg(json_build_object('uri', bl.list_uri, 'tracks', bl.tracks)
    \\            ORDER BY bl.tracks DESC, bl.list_uri), '[]') FROM bin_lists AS bl WHERE bl.start = b.start AND bl.did = b.did)
    \\        ) ORDER BY b.place), '[]') FROM bin_people AS b WHERE b.start = s.start)
    \\    ) ORDER BY s.start), '[]') FROM series AS s),
    \\  'tracks', (SELECT COALESCE(json_agg(json_build_object('uri', uri, 'likes', likes, 'likers', likers)
    \\    ORDER BY likes DESC, last_at DESC, uri), '[]') FROM top_liked),
    \\  'added_tracks', (SELECT COALESCE(json_agg(json_build_object('uri', uri, 'lists', lists, 'list_uris', list_uris)
    \\    ORDER BY lists DESC, last_at DESC, uri), '[]') FROM top_added),
    \\  'people', (SELECT COALESCE(json_agg(json_build_object('did', p.did, 'likes', p.likes, 'adds', p.adds, 'liked', p.liked,
    \\      'made', (SELECT COALESCE(json_agg(m.uri ORDER BY m.created DESC, m.uri), '[]') FROM people_made AS m WHERE m.did = p.did))
    \\    ORDER BY p.likes + p.adds DESC, p.last_at DESC, p.did), '[]') FROM people AS p),
    \\  'playlists', (SELECT COALESCE(json_agg(json_build_object('uri', uri, 'did', did, 'name', name, 'created', created,
    \\      'tracks', tracks, 'cover', cover) ORDER BY created DESC, uri), '[]') FROM shelf),
    \\  'list_names', (SELECT COALESCE(json_object_agg(p.uri, p.name), '{}') FROM playlists AS p
    \\    WHERE p.uri IN (SELECT uri FROM ref_lists UNION SELECT uri FROM people_made)),
    \\  'profiles', (SELECT COALESCE(json_object_agg(d.did, json_build_object(
    \\      'handle', lower(a.handle), 'display_name', a.display_name,
++ "\n      'avatar', " ++ avatar ++ "\n" ++
    \\    )), '{}')
    \\    FROM ref_dids AS d
    \\    LEFT JOIN plyr_index.actor_identities AS a ON a.did = d.did
    \\    LEFT JOIN plyr_index.profile_records AS pr ON pr.owner_did = d.did AND pr.collection = $8 AND pr.rkey = 'self' AND NOT pr.deleted),
    \\  'track_info', (SELECT COALESCE(json_object_agg(l.record_uri, json_build_object(
    \\      'title', l.title, 'did', l.owner_did,
    \\      'artist', COALESCE(NULLIF(NULLIF(trim(a.display_name), a.handle), a.did), NULLIF(trim(l.artist_name), ''), a.handle),
++ "\n      'image', COALESCE(l.image_url, " ++ avatar ++ ")\n" ++
    \\    )), '{}')
    \\    FROM ref_uris AS r JOIN listed AS l ON l.record_uri = r.uri
    \\    LEFT JOIN plyr_index.actor_identities AS a ON a.did = l.owner_did
    \\    LEFT JOIN plyr_index.profile_records AS pr ON pr.owner_did = l.owner_did AND pr.collection = $8 AND pr.rkey = 'self' AND NOT pr.deleted)
    \\)::text
;

test "people query takes a range and an artist DID" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expectEqual(Range.month, (try Query.parse(a, "/xrpc")).range);
    const artist = try Query.parse(a, "/xrpc?range=week&artist=did%3Aplc%3Aabc");
    try std.testing.expectEqual(Range.week, artist.range);
    try std.testing.expectEqualStrings("did:plc:abc", artist.artist.?);
    try std.testing.expectError(error.InvalidQuery, Query.parse(a, "/xrpc?range=day"));
    try std.testing.expectError(error.InvalidQuery, Query.parse(a, "/xrpc?artist=stellz.bsky.social"));
    try std.testing.expectError(error.InvalidQuery, Query.parse(a, "/xrpc?artist=did:plc:a&artist=did:plc:b"));
    try std.testing.expectError(error.InvalidQuery, Query.parse(a, "/xrpc?artist=did:plc:a'--"));
    try std.testing.expectError(error.InvalidQuery, Query.parse(a, "/xrpc?period=week"));
}

test "stats people dates likes and playlist adds and names who did them" {
    const url = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    const io = threaded.io();
    const lock = @import("../testing/postgres_lock.zig");
    lock.lock(io);
    defer lock.unlock(io);
    var database = try @import("../index/postgres_track_store.zig").PostgresTrackStore.init(allocator, io, std.mem.span(url), 2);
    defer database.deinit();
    const pool = database.pool;
    var name = (try pool.row("SELECT current_database()", .{})).?;
    const safe = std.mem.eql(u8, try name.get([]const u8, 0), "zig_test");
    try name.deinit();
    if (!safe) return error.UnsafeTestDatabase;
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.account_availability (repo_did text PRIMARY KEY, available boolean)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.track_records (record_uri text PRIMARY KEY, owner_did text, collection text, title text, artist_name text, image_url text, support_gate_type text, deleted boolean DEFAULT false, self_labels text[] DEFAULT '{}', record_created_at_us bigint DEFAULT (extract(epoch FROM now() - interval '100 days') * 1000000)::bigint)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.track_policies (record_uri text PRIMARY KEY, visibility text, moderation_decision text, operator_labels jsonb DEFAULT '[]')", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.like_records (record_uri text PRIMARY KEY, owner_did text, collection text, subject_uri text, deleted boolean DEFAULT false, record_created_at_us bigint, indexed_at_us bigint)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.list_records (record_uri text PRIMARY KEY, owner_did text, collection text, list_type text, name text, deleted boolean DEFAULT false, record_created_at_us bigint, indexed_at_us bigint DEFAULT 0)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.list_members (list_uri text REFERENCES plyr_index.list_records ON DELETE CASCADE, position smallint, track_uri text, track_cid text DEFAULT 'c', PRIMARY KEY (list_uri, position))", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.list_policies (record_uri text PRIMARY KEY, moderation_decision text)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.actor_identities (did text PRIMARY KEY, handle text, display_name text, avatar_url text)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.profile_records (owner_did text, collection text, rkey text, avatar text, deleted boolean DEFAULT false)", .{});
    _ = try pool.exec(@embedFile("migration_0077_list_member_adds"), .{});

    _ = try pool.exec("INSERT INTO plyr_index.account_availability VALUES ('a',true),('b',true),('fan',true),('dj',true),('gone',false)", .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.track_records (record_uri, owner_did, collection, title, image_url) VALUES
        \\('t1','a','fm.plyr.track','one','https://pds.example/xrpc/com.atproto.sync.getBlob?did=did%3Aplc%3Aa&cid=bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),('t2','a','fm.plyr.track','two',null),
        \\('t3','b','fm.plyr.track','three','https://img/3'),('hidden','a','fm.plyr.track','h',null)
    , .{});
    _ = try pool.exec("INSERT INTO plyr_index.track_policies VALUES ('hidden','private',null,'[]')", .{});
    _ = try pool.exec("INSERT INTO plyr_index.actor_identities VALUES ('fan','fan.example','Fan',null),('dj','dj.example','DJ','https://av/dj'),('a','a.example','a.example','https://av/a')", .{});
    _ = try pool.exec("UPDATE plyr_index.track_records SET artist_name = 'Ay' WHERE owner_did = 'a'", .{});
    // fan liked t1 twice (counts once) and t3 today (seconds ago: hours ago is yesterday just after midnight); dj liked t1 ten days ago; a gone account and a private track never count
    _ = try pool.exec(
        \\INSERT INTO plyr_index.like_records (record_uri, owner_did, collection, subject_uri, record_created_at_us) VALUES
        \\('l1','fan','fm.plyr.like','t1',(extract(epoch FROM now() - interval '1 second') * 1000000)::bigint),
        \\('l2','fan','fm.plyr.like','t1',(extract(epoch FROM now() - interval '2 seconds') * 1000000)::bigint),
        \\('l3','fan','fm.plyr.like','t3',(extract(epoch FROM now() - interval '3 seconds') * 1000000)::bigint),
        \\('l4','dj','fm.plyr.like','t1',(extract(epoch FROM now() - interval '10 days') * 1000000)::bigint),
        \\('l5','gone','fm.plyr.like','t1',(extract(epoch FROM now()) * 1000000)::bigint),
        \\('l6','fan','fm.plyr.like','hidden',(extract(epoch FROM now()) * 1000000)::bigint),
        \\('l7','dj','fm.plyr.like','t3',(extract(epoch FROM now() + interval '3 days') * 1000000)::bigint)
    , .{});
    // a like claiming a time before its track existed counts from the track's upload
    _ = try pool.exec("UPDATE plyr_index.track_records SET record_created_at_us = (extract(epoch FROM now() - interval '1 day') * 1000000)::bigint WHERE record_uri = 't2'", .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.like_records (record_uri, owner_did, collection, subject_uri, record_created_at_us) VALUES
        \\('l8','dj','fm.plyr.like','t2',0)
    , .{});
    // dj's playlist made a month ago with t3, indexed for the first time together: t3 is dated a month back
    _ = try pool.exec(
        \\INSERT INTO plyr_index.list_records (record_uri, owner_did, collection, list_type, name, record_created_at_us) VALUES ('at://dj/fm.plyr.list/p','dj','fm.plyr.list','playlist','late night',(extract(epoch FROM now() - interval '40 days') * 1000000)::bigint);
        \\INSERT INTO plyr_index.list_members (list_uri, position, track_uri) VALUES ('at://dj/fm.plyr.list/p',0,'t3')
    , .{});
    // fan made an empty playlist a month ago and put t2 in it today: today's add
    _ = try pool.exec("INSERT INTO plyr_index.list_records (record_uri, owner_did, collection, list_type, name, record_created_at_us) VALUES ('at://fan/fm.plyr.list/e','fan','fm.plyr.list','playlist','empty at first',(extract(epoch FROM now() - interval '35 days') * 1000000)::bigint)", .{});
    _ = try pool.exec("INSERT INTO plyr_index.list_members (list_uri, position, track_uri) VALUES ('at://fan/fm.plyr.list/e',0,'t2')", .{});
    // a new version adds t1 and t2: those are dated now; re-projecting t3 keeps its date
    _ = try pool.exec("DELETE FROM plyr_index.list_members WHERE list_uri = 'at://dj/fm.plyr.list/p'", .{});
    _ = try pool.exec("INSERT INTO plyr_index.list_members (list_uri, position, track_uri) VALUES ('at://dj/fm.plyr.list/p',0,'t3'),('at://dj/fm.plyr.list/p',1,'t1'),('at://dj/fm.plyr.list/p',2,'t2')", .{});
    // fan's new playlist from today with t3; an album never counts
    _ = try pool.exec("INSERT INTO plyr_index.list_records (record_uri, owner_did, collection, list_type, name, record_created_at_us) VALUES ('at://fan/fm.plyr.list/q','fan','fm.plyr.list','playlist','faves',(extract(epoch FROM now() - interval '1 second') * 1000000)::bigint),('at://a/fm.plyr.list/al','a','fm.plyr.list','album','lp',(extract(epoch FROM now()) * 1000000)::bigint)", .{});
    _ = try pool.exec("INSERT INTO plyr_index.list_members (list_uri, position, track_uri) VALUES ('at://fan/fm.plyr.list/q',0,'t3'),('at://a/fm.plyr.list/al',0,'t1')", .{});

    var store: PostgresStatsPeopleStore = .{ .pool = pool, .io = io, .collection = "fm.plyr.track", .like_collection = "fm.plyr.like", .list_collection = "fm.plyr.list", .profile_collection = "app.bsky.actor.profile", .cache_allocator = allocator };
    defer store.deinit();
    const People = struct {
        likes: i64,
        likers: i64,
        added: i64,
        adders: i64,
        lists: i64,
        new_playlists: i64,
        bucket_hours: i64,
        likes_over: i64,
        likers_over: i64,
        adds_over: i64,
        adders_over: i64,
        series: []const struct { likes: i64, adds: i64, top: ?[]const u8, people: []const struct { did: []const u8, likes: i64, adds: i64, counted_likes: i64, counted_adds: i64, liked: []const []const u8 } },
        tracks: []const struct { uri: []const u8, likes: i64, likers: []const []const u8 },
        added_tracks: []const struct { uri: []const u8, lists: i64 },
        people: []const struct { did: []const u8, likes: i64, adds: i64, made: []const []const u8 },
        playlists: []const struct { uri: []const u8, name: []const u8, tracks: i64, cover: []const u8 },
        track_info: struct { t2: ?struct { artist: []const u8, image: []const u8 } = null },
    };

    const week_json = try store.get(allocator, .{ .range = .week });
    defer allocator.free(week_json);
    const week = try std.json.parseFromSlice(People, allocator, week_json, .{ .ignore_unknown_fields = true });
    defer week.deinit();
    try std.testing.expectEqual(@as(i64, 3), week.value.likes);
    try std.testing.expectEqual(@as(i64, 2), week.value.likers);
    // t1 and t2 into late night, t3 into faves, t2 into the once-empty playlist
    try std.testing.expectEqual(@as(i64, 4), week.value.added);
    try std.testing.expectEqual(@as(i64, 2), week.value.adders);
    try std.testing.expectEqual(@as(i64, 3), week.value.lists);
    try std.testing.expectEqual(@as(i64, 1), week.value.new_playlists);
    try std.testing.expectEqual(@as(i64, 24), week.value.bucket_hours);
    try std.testing.expectEqual(@as(usize, 7), week.value.series.len);
    const today = week.value.series[6];
    try std.testing.expectEqual(@as(i64, 2), today.likes);
    try std.testing.expectEqual(@as(i64, 4), today.adds);
    // dj's like dated before t2 existed lands on t2's upload, yesterday
    try std.testing.expectEqual(@as(i64, 1), week.value.series[5].likes);
    // the day's most acted-on track with a cover
    try std.testing.expectEqualStrings("t1", today.top.?);
    try std.testing.expectEqualStrings("fan", today.people[0].did);
    try std.testing.expectEqual(@as(i64, 2), today.people[0].likes);
    try std.testing.expectEqual(@as(usize, 2), today.people[0].liked.len);
    try std.testing.expectEqualStrings("t1", week.value.tracks[0].uri);
    try std.testing.expectEqualStrings("fan", week.value.tracks[0].likers[0]);
    try std.testing.expectEqualStrings("faves", week.value.playlists[0].name);
    try std.testing.expectEqualStrings("t3", week.value.playlists[0].cover);
    try std.testing.expectEqualStrings("at://fan/fm.plyr.list/q", week.value.people[0].made[0]);
    // no cover of its own, and an account whose name is only its handle: what its track shows everywhere else
    try std.testing.expectEqualStrings("https://av/a", week.value.track_info.t2.?.image);
    try std.testing.expectEqualStrings("Ay", week.value.track_info.t2.?.artist);
    try std.testing.expect(std.mem.find(u8, week_json, "\"display_name\":\"DJ\"") != null);
    try std.testing.expect(std.mem.find(u8, week_json, "late night") != null);
    try std.testing.expect(std.mem.find(u8, week_json, "https://media.plyr.fm/images/bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?did=did:plc:a") != null);
    try std.testing.expect(std.mem.find(u8, week_json, "getBlob") == null);

    const month_json = try store.get(allocator, .{ .range = .month });
    defer allocator.free(month_json);
    const month = try std.json.parseFromSlice(People, allocator, month_json, .{ .ignore_unknown_fields = true });
    defer month.deinit();
    try std.testing.expectEqual(@as(i64, 4), month.value.likes);
    try std.testing.expectEqual(@as(i64, 2), month.value.tracks[0].likes);
    try std.testing.expectEqual(@as(i64, 4), month.value.added);

    const all_json = try store.get(allocator, .{ .range = .all });
    defer allocator.free(all_json);
    const all = try std.json.parseFromSlice(People, allocator, all_json, .{ .ignore_unknown_fields = true });
    defer all.deinit();
    try std.testing.expectEqual(@as(i64, 5), all.value.added);
    try std.testing.expectEqual(@as(i64, 168), all.value.bucket_hours);
    // the all-time bars start at the oldest track, not at a like's claimed 1970
    try std.testing.expect(all.value.series.len <= 16);
    try std.testing.expectEqualStrings("t3", all.value.added_tracks[0].uri);
    try std.testing.expectEqual(@as(i64, 2), all.value.added_tracks[0].lists);

    // one artist: only b's track
    const artist_json = try store.get(allocator, .{ .range = .week, .artist = "b" });
    defer allocator.free(artist_json);
    const artist = try std.json.parseFromSlice(People, allocator, artist_json, .{ .ignore_unknown_fields = true });
    defer artist.deinit();
    try std.testing.expectEqual(@as(i64, 1), artist.value.likes);
    try std.testing.expectEqual(@as(i64, 1), artist.value.added);
    try std.testing.expectEqualStrings("t3", artist.value.tracks[0].uri);

    // a track taken out of a playlist stops counting; putting it back keeps its first time
    _ = try pool.exec("DELETE FROM plyr_index.list_members WHERE list_uri = 'at://fan/fm.plyr.list/q'", .{});
    store.cached[@backingInt(Range.week)].?.refreshed_ns -= 61 * std.time.ns_per_s;
    const removed_json = try store.get(allocator, .{ .range = .week });
    defer allocator.free(removed_json);
    const removed = try std.json.parseFromSlice(People, allocator, removed_json, .{ .ignore_unknown_fields = true });
    defer removed.deinit();
    try std.testing.expectEqual(@as(i64, 3), removed.value.added);
    try std.testing.expectEqual(@as(i64, 0), removed.value.new_playlists);
    try std.testing.expectEqual(@as(i64, 0), removed.value.likes_over);

    // a spree on one day: 40 likes and 35 playlist adds count as 30 of each, and the person's own tallies stay whole
    _ = try pool.exec("DELETE FROM plyr_index.like_records", .{});
    _ = try pool.exec("DELETE FROM plyr_index.list_records", .{});
    _ = try pool.exec("INSERT INTO plyr_index.account_availability VALUES ('spree',true)", .{});
    _ = try pool.exec("INSERT INTO plyr_index.track_records (record_uri, owner_did, collection, title) SELECT 's' || n, 'a', 'fm.plyr.track', 's' FROM generate_series(1, 40) AS n", .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.like_records (record_uri, owner_did, collection, subject_uri, record_created_at_us)
        \\SELECT 'sl' || n, 'spree', 'fm.plyr.like', 's' || n, (extract(epoch FROM date_trunc('day', now(), 'UTC') - interval '12 hours') * 1000000)::bigint + n FROM generate_series(1, 40) AS n
        \\UNION ALL SELECT 'fl', 'fan', 'fm.plyr.like', 't1', (extract(epoch FROM date_trunc('day', now(), 'UTC') - interval '12 hours') * 1000000)::bigint
        \\UNION ALL SELECT 'sd', 'spree', 'fm.plyr.like', 't1', (extract(epoch FROM date_trunc('day', now(), 'UTC') - interval '36 hours') * 1000000)::bigint
    , .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.list_records (record_uri, owner_did, collection, list_type, name, record_created_at_us) VALUES ('at://spree/fm.plyr.list/s','spree','fm.plyr.list','playlist','everything',(extract(epoch FROM date_trunc('day', now(), 'UTC') - interval '12 hours') * 1000000)::bigint);
        \\INSERT INTO plyr_index.list_members (list_uri, position, track_uri) SELECT 'at://spree/fm.plyr.list/s', n, 's' || n FROM generate_series(1, 35) AS n
    , .{});
    store.cached[@backingInt(Range.week)].?.refreshed_ns -= 61 * std.time.ns_per_s;
    const spree_json = try store.get(allocator, .{ .range = .week });
    defer allocator.free(spree_json);
    const spree = try std.json.parseFromSlice(People, allocator, spree_json, .{ .ignore_unknown_fields = true });
    defer spree.deinit();
    try std.testing.expectEqual(@as(i64, 32), spree.value.likes);
    try std.testing.expectEqual(@as(i64, 2), spree.value.likers);
    try std.testing.expectEqual(@as(i64, 10), spree.value.likes_over);
    try std.testing.expectEqual(@as(i64, 1), spree.value.likers_over);
    try std.testing.expectEqual(@as(i64, 30), spree.value.added);
    try std.testing.expectEqual(@as(i64, 5), spree.value.adds_over);
    try std.testing.expectEqual(@as(i64, 1), spree.value.adders_over);
    const spree_day = spree.value.series[5];
    try std.testing.expectEqual(@as(i64, 31), spree_day.likes);
    try std.testing.expectEqual(@as(i64, 30), spree_day.adds);
    try std.testing.expectEqualStrings("spree", spree_day.people[0].did);
    try std.testing.expectEqual(@as(i64, 40), spree_day.people[0].likes);
    try std.testing.expectEqual(@as(i64, 30), spree_day.people[0].counted_likes);
    try std.testing.expectEqual(@as(i64, 35), spree_day.people[0].adds);
    try std.testing.expectEqual(@as(i64, 30), spree_day.people[0].counted_adds);
    try std.testing.expectEqual(@as(i64, 41), spree.value.people[0].likes);
}
