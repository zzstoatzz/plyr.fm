//! Tracks to add to a playlist. Four signals each rank the catalog on their
//! own: playlists that hold the same tracks, playlists and tags the name
//! mentions, what the audio sounds like (the atlas's vectors), and likes
//! shared by the same people. The ranks are then added up, so no one signal's
//! scale decides, and the strongest one is given as the reason.

const std = @import("std");
const pg = @import("pg");
const check_accounts = @import("check_accounts.zig");
const composed = @import("postgres_composed_track_store.zig");
const domain = @import("../domain/playlist_suggestions.zig");
const postgres_read = @import("postgres_read.zig");
const store_module = @import("playlist_suggestion_store.zig");

const PlaylistSuggestionStore = store_module.PlaylistSuggestionStore;

pub const PostgresPlaylistSuggestionStore = struct {
    pool: *pg.Pool,

    pub fn store(self: *PostgresPlaylistSuggestionStore) PlaylistSuggestionStore {
        return .{ .context = self, .list_fn = listOpaque };
    }

    fn listOpaque(context: *anyopaque, allocator: std.mem.Allocator, request: store_module.Request) PlaylistSuggestionStore.Error![]domain.Suggestion {
        return postgres_read.run(PlaylistSuggestionStore.Error![]domain.Suggestion, listOnce, .{ context, allocator, request });
    }

    fn listOnce(context: *anyopaque, allocator: std.mem.Allocator, request: store_module.Request) postgres_read.Error![]domain.Suggestion {
        const self: *PostgresPlaylistSuggestionStore = @ptrCast(@alignCast(context));
        const conn = self.pool.acquire() catch return error.IndexUnavailable;
        defer self.pool.release(conn);
        var result = conn.queryOpts(suggestion_query, .{
            request.track_collection,
            request.profile_collection,
            request.like_collection,
            request.seeds,
            request.exclude,
            @as(i64, @intCast(request.limit)),
            request.viewer orelse "",
            request.words,
            request.list_collection,
        }, .{ .cache_name = "plyr_playlist_suggestions" }) catch |err| {
            std.log.err("playlist suggestion query failed: {}: {s}", .{ err, if (conn.err) |pg_err| pg_err.message else "" });
            return postgres_read.failure(conn, err);
        };
        defer result.deinit();

        var data: std.ArrayList(domain.Suggestion) = .empty;
        while (result.next() catch |err| return postgres_read.failure(conn, err)) |row| {
            try data.append(allocator, decode(allocator, row) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => {
                    std.log.err("playlist suggestion decode failed: {}", .{err});
                    return error.CorruptProjection;
                },
            });
        }
        return data.toOwnedSlice(allocator);
    }
};

fn decode(allocator: std.mem.Allocator, row: anytype) !domain.Suggestion {
    const extra = composed.projected_column_count;
    return .{
        .track = try composed.decodeRow(allocator, row),
        .reason = try parse(domain.Reason, allocator, try row.get([]const u8, extra)),
        .liked_by = try parse([]const []const u8, allocator, try row.get([]const u8, extra + 1)),
    };
}

fn parse(comptime T: type, allocator: std.mem.Allocator, text: []const u8) !T {
    return std.json.parseFromSliceLeaky(T, allocator, text, .{ .allocate = .alloc_always });
}

/// Whether `text` mentions a word of the name: as a word of its own or, for
/// longer words, anywhere once spacing and punctuation are gone ("lo-fi beats").
fn mentions(comptime text: []const u8) []const u8 {
    return "(word = ANY(regexp_split_to_array(lower(" ++ text ++ "), '[^[:alnum:]]+'))" ++
        " OR (length(word) > 3 AND strpos(regexp_replace(lower(" ++ text ++ "), '[^[:alnum:]]+', '', 'g'), word) > 0))";
}

const suggestion_query =
    \\WITH eligible AS MATERIALIZED (
    \\  SELECT v.record_uri AS uri, v.owner_did, v.title, COALESCE(likes.like_count, 0) AS like_count
++ "\n" ++ composed.page_from ++ "\n" ++
    \\LEFT JOIN plyr_index.track_like_counts AS likes
    \\  ON likes.collection = $3 AND likes.subject_uri = v.record_uri
    \\WHERE v.record_uri <> ALL($4::text[]) AND v.record_uri <> ALL($5::text[])
++ "\n" ++ composed.discovery_policy ++ "\n" ++
    \\),
    \\seeds AS MATERIALIZED (
    \\  SELECT v.record_uri AS uri, v.title
    \\  FROM plyr_index.track_records AS v
    \\  JOIN plyr_index.account_availability AS aa ON aa.repo_did = v.owner_did AND aa.available
    \\  LEFT JOIN plyr_index.track_policies AS pol ON pol.record_uri = v.record_uri
    \\  WHERE v.record_uri = ANY($4::text[]) AND v.collection = $1 AND NOT v.deleted
    \\    AND COALESCE(pol.visibility, 'public') <> 'private'
    \\),
    \\lists AS MATERIALIZED (
    \\  SELECT r.record_uri AS uri, r.name, r.owner_did
    \\  FROM plyr_index.list_records AS r
    \\  JOIN plyr_index.account_availability AS aa ON aa.repo_did = r.owner_did AND aa.available
    \\  WHERE r.collection = $9 AND r.list_type = 'playlist' AND NOT r.deleted
    \\    AND COALESCE(r.name, '') <> '' AND r.owner_did <> $7
    \\    AND NOT EXISTS (SELECT 1 FROM plyr_index.list_policies AS list_pol
    \\      WHERE list_pol.record_uri = r.record_uri AND list_pol.moderation_decision = 'exclude')
++ "\n" ++ check_accounts.excluded("r.owner_did") ++ "\n" ++
    \\),
    \\words AS (SELECT lower(word) AS word FROM unnest($8::text[]) AS w(word)),
    \\listed AS (
    \\  SELECT DISTINCT ON (uri) uri, SUM(shared) OVER (PARTITION BY uri)::float8 AS score,
    \\    list_uri, via_uri, via_title
    \\  FROM (
    \\    SELECT other.track_uri AS uri, lists.uri AS list_uri, COUNT(DISTINCT seeds.uri) AS shared,
    \\      (array_agg(seeds.uri ORDER BY array_position($4::text[], seeds.uri) DESC))[1] AS via_uri,
    \\      (array_agg(seeds.title ORDER BY array_position($4::text[], seeds.uri) DESC))[1] AS via_title
    \\    FROM seeds
    \\    JOIN plyr_index.list_members AS mine ON mine.track_uri = seeds.uri
    \\    JOIN lists ON lists.uri = mine.list_uri
    \\    JOIN plyr_index.list_members AS other ON other.list_uri = lists.uri
    \\    GROUP BY other.track_uri, lists.uri
    \\  ) AS pairs
    \\  ORDER BY uri, shared DESC, list_uri
    \\),
    \\named AS (
    \\  SELECT DISTINCT ON (members.track_uri) members.track_uri AS uri, hits.score, hits.uri AS list_uri
    \\  FROM (
    \\    SELECT lists.uri, COUNT(*)::float8 AS score FROM lists JOIN words ON
++ " " ++ mentions("lists.name") ++ "\n" ++
    \\    GROUP BY lists.uri
    \\  ) AS hits
    \\  JOIN plyr_index.list_members AS members ON members.list_uri = hits.uri
    \\  ORDER BY members.track_uri, hits.score DESC, hits.uri
    \\),
    \\titled AS (
    \\  SELECT eligible.uri, COUNT(*)::float8 AS score FROM eligible JOIN words ON
++ " " ++ mentions("eligible.title") ++ "\n" ++
    \\  GROUP BY eligible.uri
    \\),
    \\tagged AS (
    \\  SELECT tags.record_uri AS uri, COUNT(DISTINCT word)::float8 AS score, min(tag.name) AS tag
    \\  FROM plyr_index.track_tag_records AS tags
    \\  CROSS JOIN LATERAL unnest(tags.tags) AS tag(name)
    \\  JOIN words ON
++ " " ++ mentions("tag.name") ++ "\n" ++
    \\  WHERE tags.tags_present
    \\  GROUP BY tags.record_uri
    \\),
    \\-- what "sounds like" is measured from: the newest in the playlist, or,
    \\-- before its first track, the few best liked that its name turned up
    \\heard AS MATERIALIZED (
    \\  (SELECT seeds.uri, seeds.title, e.embedding
    \\  FROM seeds JOIN plyr_index.track_embeddings AS e ON e.record_uri = seeds.uri
    \\  ORDER BY array_position($4::text[], seeds.uri) DESC
    \\  LIMIT 8)
    \\  UNION ALL
    \\  (SELECT eligible.uri, eligible.title, e.embedding
    \\  FROM eligible
    \\  JOIN plyr_index.track_embeddings AS e ON e.record_uri = eligible.uri
    \\  WHERE cardinality($4::text[]) = 0
    \\    AND (eligible.uri IN (SELECT uri FROM named) OR eligible.uri IN (SELECT uri FROM titled))
    \\  ORDER BY eligible.like_count DESC, eligible.uri
    \\  LIMIT 5)
    \\),
    \\sounding AS (
    \\  SELECT near.uri, SUM(1.0 / near.place)::float8 AS score,
    \\    (array_agg(heard.uri ORDER BY near.distance))[1] AS via_uri,
    \\    (array_agg(heard.title ORDER BY near.distance))[1] AS via_title
    \\  FROM heard
    \\  CROSS JOIN LATERAL (
    \\    SELECT eligible.uri, e.embedding <=> heard.embedding AS distance,
    \\      ROW_NUMBER() OVER (ORDER BY e.embedding <=> heard.embedding, eligible.uri) AS place
    \\    FROM eligible JOIN plyr_index.track_embeddings AS e ON e.record_uri = eligible.uri
    \\    WHERE eligible.uri <> heard.uri
    \\    ORDER BY place
    \\    LIMIT 12
    \\  ) AS near
    \\  WHERE near.distance < 0.5
    \\  GROUP BY near.uri
    \\),
    \\-- shared likers over the square root of all likes, so the most liked
    \\-- tracks don't go with everything
    \\liked AS (
    \\  SELECT eligible.uri, SUM(shared / sqrt(GREATEST(eligible.like_count, shared)))::float8 AS score,
    \\    (array_agg(pairs.via_uri ORDER BY shared DESC, pairs.via_uri))[1] AS via_uri,
    \\    (array_agg(pairs.via_title ORDER BY shared DESC, pairs.via_uri))[1] AS via_title
    \\  FROM (
    \\    SELECT other.subject_uri AS uri, seeds.uri AS via_uri, seeds.title AS via_title,
    \\      COUNT(DISTINCT other.owner_did) AS shared
    \\    FROM seeds
    \\    JOIN plyr_index.like_records AS mine
    \\      ON mine.subject_uri = seeds.uri AND mine.collection = $3 AND NOT mine.deleted AND mine.owner_did <> $7
    \\    JOIN plyr_index.account_availability AS liker ON liker.repo_did = mine.owner_did AND liker.available
    \\    JOIN plyr_index.like_records AS other
    \\      ON other.owner_did = mine.owner_did AND other.collection = $3 AND NOT other.deleted
    \\    GROUP BY other.subject_uri, seeds.uri, seeds.title
    \\    HAVING COUNT(DISTINCT other.owner_did) > 1
    \\  ) AS pairs
    \\  JOIN eligible ON eligible.uri = pairs.uri
    \\  GROUP BY eligible.uri
    \\),
    \\ranked AS (
    \\  SELECT signals.*, eligible.owner_did, eligible.like_count,
    \\    weight / (2 + ROW_NUMBER() OVER (PARTITION BY kind, weight
    \\      ORDER BY score DESC, eligible.like_count DESC, signals.uri)) AS points
    \\  FROM (
    \\    SELECT uri, 'list' AS kind, 1.0::float8 AS weight, score, list_uri, via_uri, via_title, NULL::text AS tag FROM listed
    \\    UNION ALL SELECT uri, 'sound', CASE WHEN cardinality($4::text[]) = 0 THEN 0.7 ELSE 0.95 END, score, NULL, via_uri, via_title, NULL FROM sounding
    \\    UNION ALL SELECT uri, 'list', 0.8, score, list_uri, NULL, NULL, NULL FROM named
    \\    UNION ALL SELECT uri, 'liked', 0.7, score, NULL, via_uri, via_title, NULL FROM liked
    \\    UNION ALL SELECT uri, 'title', 0.6, score, NULL, NULL, NULL, NULL FROM titled
    \\    UNION ALL SELECT uri, 'tag', 0.5, score, NULL, NULL, NULL, tag FROM tagged
    \\  ) AS signals
    \\  JOIN eligible ON eligible.uri = signals.uri
    \\),
    \\best AS (
    \\  SELECT DISTINCT ON (uri) *, SUM(points) OVER (PARTITION BY uri) AS total
    \\  FROM ranked
    \\  ORDER BY uri, points DESC, kind
    \\),
    \\-- one track per artist and two from the same playlist before any repeats
    \\page AS MATERIALIZED (
    \\  SELECT *, GREATEST(
    \\    ROW_NUMBER() OVER (PARTITION BY owner_did ORDER BY total DESC, uri),
    \\    (ROW_NUMBER() OVER (PARTITION BY COALESCE(list_uri, uri) ORDER BY total DESC, uri) + 1) / 2
    \\  ) AS turn
    \\  FROM best
    \\  ORDER BY turn, total DESC, like_count DESC, uri
    \\  LIMIT $6::bigint
    \\)
    \\SELECT
++ composed.projected_columns ++
    \\,
    \\  jsonb_build_object(
    \\    'kind', page.kind,
    \\    'tag', page.tag,
    \\    'track', CASE WHEN page.via_uri IS NOT NULL THEN jsonb_build_object('uri', page.via_uri, 'title', page.via_title) END,
    \\    'list', CASE WHEN lists.uri IS NOT NULL THEN jsonb_build_object('uri', lists.uri, 'name', lists.name, 'owner', jsonb_build_object(
    \\      'did', lists.owner_did, 'handle', lower(curator.handle), 'display_name', curator.display_name,
    \\      'avatar_url', COALESCE(curator.avatar_url, NULLIF(curator_p.avatar, '')))) END
    \\  )::text,
    \\  (SELECT COALESCE(jsonb_agg(fans.owner_did), '[]'::jsonb) FROM (
    \\    SELECT DISTINCT fan.owner_did FROM plyr_index.like_records AS fan
    \\    JOIN plyr_index.account_availability AS fan_aa ON fan_aa.repo_did = fan.owner_did AND fan_aa.available
    \\    WHERE fan.subject_uri = v.record_uri AND fan.collection = $3 AND NOT fan.deleted
    \\      AND fan.owner_did <> $7 AND fan.owner_did <> v.owner_did
    \\    ORDER BY fan.owner_did LIMIT 100
    \\  ) AS fans)::text
    \\FROM page
    \\JOIN plyr_index.track_records AS v ON v.record_uri = page.uri
++ "\n" ++ composed.projected_joins ++ "\n" ++
    \\LEFT JOIN lists ON lists.uri = page.list_uri
    \\LEFT JOIN plyr_index.actor_identities AS curator ON curator.did = lists.owner_did
    \\LEFT JOIN plyr_index.profile_records AS curator_p ON curator_p.owner_did = lists.owner_did
    \\  AND curator_p.collection = $2 AND curator_p.rkey = 'self' AND NOT curator_p.deleted
    \\ORDER BY page.turn, page.total DESC, page.like_count DESC, v.record_uri
;
