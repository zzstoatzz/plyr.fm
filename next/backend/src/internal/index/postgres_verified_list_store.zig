//! PostgreSQL adapter for verified public lists and exact member hydration.
//!
//! The list record and order come only from the authenticated repository
//! projection. Member tracks reuse the composed track decoder and are eligible
//! only on an exact URI/CID match under the same account, access, moderation,
//! and metrics policy as standalone track reads.

const std = @import("std");
const public_media = @import("../delivery/public_media.zig");
const pg = @import("pg");
const zat = @import("zat");
const verified_list = @import("../domain/verified_list.zig");
const album_id = @import("../identity/album_id.zig");
const playlist_id = @import("../identity/playlist_id.zig");
const store_module = @import("verified_list_store.zig");
const composed_track = @import("postgres_composed_track_store.zig");
const lexicon_value = @import("../atproto/lexicon_value.zig");
const VerifiedListStore = store_module.VerifiedListStore;

pub const PostgresVerifiedListStore = struct {
    pool: *pg.Pool,
    like_collection: []const u8,

    pub fn store(self: *PostgresVerifiedListStore) VerifiedListStore {
        return .{
            .context = self,
            .list_by_owner_fn = listOpaque,
            .get_by_uri_fn = getOpaque,
        };
    }

    fn listOpaque(
        context: *anyopaque,
        allocator: std.mem.Allocator,
        request: store_module.CollectionRequest,
    ) VerifiedListStore.Error![]store_module.CollectionItem {
        const self: *PostgresVerifiedListStore = @ptrCast(@alignCast(context));
        return self.listByOwner(allocator, request);
    }

    fn getOpaque(
        context: *anyopaque,
        allocator: std.mem.Allocator,
        request: store_module.DetailRequest,
    ) VerifiedListStore.Error!?verified_list.Detail {
        const self: *PostgresVerifiedListStore = @ptrCast(@alignCast(context));
        return self.getByUri(allocator, request);
    }

    fn listByOwner(
        self: *PostgresVerifiedListStore,
        allocator: std.mem.Allocator,
        request: store_module.CollectionRequest,
    ) VerifiedListStore.Error![]store_module.CollectionItem {
        const limit: i64 = @intCast(request.limit);
        const conn = self.pool.acquire() catch |err| {
            std.log.err("verified list collection connection failed: {}", .{err});
            return error.IndexUnavailable;
        };
        defer self.pool.release(conn);
        var result = if (request.after) |after| blk: {
            break :blk conn.query(collection_after_query, .{
                request.collection,
                request.profile_collection,
                @tagName(request.kind),
                request.owner_did,
                after.created_at_us,
                after.at_uri,
                limit,
            }) catch |err| {
                logQueryError(conn, "verified list collection query failed", err);
                return error.IndexUnavailable;
            };
        } else blk: {
            break :blk conn.query(collection_query, .{
                request.collection,
                request.profile_collection,
                @tagName(request.kind),
                request.owner_did,
                limit,
            }) catch |err| {
                logQueryError(conn, "verified list collection query failed", err);
                return error.IndexUnavailable;
            };
        };
        defer result.deinit();

        var items: std.ArrayList(store_module.CollectionItem) = .empty;
        errdefer items.deinit(allocator);
        while (result.next() catch |err| {
            std.log.err("verified list collection read failed: {}", .{err});
            return error.IndexUnavailable;
        }) |row| {
            const decoded = decodeSummary(allocator, row, request.kind) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => {
                    std.log.err("verified list summary decode failed: {}", .{err});
                    return error.CorruptProjection;
                },
            };
            items.append(allocator, .{
                .value = decoded,
                .created_at_us = row.get(i64, 21) catch return error.CorruptProjection,
            }) catch return error.OutOfMemory;
        }
        return items.toOwnedSlice(allocator) catch return error.OutOfMemory;
    }

    fn getByUri(
        self: *PostgresVerifiedListStore,
        allocator: std.mem.Allocator,
        request: store_module.DetailRequest,
    ) VerifiedListStore.Error!?verified_list.Detail {
        const conn = self.pool.acquire() catch |err| {
            std.log.err("verified list detail connection failed: {}", .{err});
            return error.IndexUnavailable;
        };
        defer self.pool.release(conn);
        var result = conn.query(detail_query, .{
            request.uri,
            request.list_collection,
            request.track_collection,
            request.profile_collection,
            @tagName(request.kind),
            self.like_collection,
        }) catch |err| {
            logQueryError(conn, "verified list detail query failed", err);
            return error.IndexUnavailable;
        };
        defer result.deinit();

        var header: ?Header = null;
        var members: std.ArrayList(verified_list.Member) = .empty;
        errdefer members.deinit(allocator);
        var available_count: usize = 0;
        var total_plays: i64 = 0;
        while (result.next() catch |err| {
            std.log.err("verified list detail read failed: {}", .{err});
            return error.IndexUnavailable;
        }) |row| {
            if (header == null) {
                header = decodeHeader(allocator, row, request.kind, request.uri) catch |err| switch (err) {
                    error.OutOfMemory => return error.OutOfMemory,
                    else => {
                        std.log.err("verified list header decode failed: {}", .{err});
                        return error.CorruptProjection;
                    },
                };
            } else if (!std.mem.eql(
                u8,
                header.?.record.uri,
                row.get([]const u8, 0) catch return error.CorruptProjection,
            )) return error.CorruptProjection;

            const position = row.get(?i16, 18) catch return error.CorruptProjection;
            if (position == null) {
                if (members.items.len != 0 or
                    (row.get(?[]const u8, 19) catch return error.CorruptProjection) != null or
                    (row.get(?[]const u8, 20) catch return error.CorruptProjection) != null)
                    return error.CorruptProjection;
                continue;
            }
            if (position.? < 0 or @as(usize, @intCast(position.?)) != members.items.len)
                return error.CorruptProjection;
            const subject_uri = try duplicate(
                allocator,
                row.get([]const u8, 19) catch return error.CorruptProjection,
            );
            validateRecordUri(subject_uri, request.track_collection) catch
                return error.CorruptProjection;
            const subject_cid = try duplicate(
                allocator,
                row.get([]const u8, 20) catch return error.CorruptProjection,
            );
            validateCid(allocator, subject_cid, zat.cbor.Codec.dag_cbor) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => return error.CorruptProjection,
            };

            const is_available = row.get(bool, 21) catch return error.CorruptProjection;
            const resolved = if (is_available)
                composed_track.decodeRow(allocator, shiftedRow(row, 22)) catch |err| switch (err) {
                    error.OutOfMemory => return error.OutOfMemory,
                    else => return error.CorruptProjection,
                }
            else
                null;
            if (resolved) |track| {
                if (!std.mem.eql(u8, track.record.uri, subject_uri))
                    return error.CorruptProjection;
                available_count += 1;
                total_plays = std.math.add(i64, total_plays, track.metrics.play_count) catch
                    return error.CorruptProjection;
            }
            members.append(allocator, .{
                .position = @intCast(position.?),
                .subject = .{ .uri = subject_uri, .cid = subject_cid },
                .availability = if (resolved != null) .available else .unavailable,
                .track = resolved,
            }) catch return error.OutOfMemory;
        }

        const value = header orelse return null;
        const owned_members = members.toOwnedSlice(allocator) catch return error.OutOfMemory;
        return .{
            .object = value.kind,
            .id = value.id,
            .record = value.record,
            .metadata = value.metadata,
            .owner = value.owner,
            .members = owned_members,
            .metrics = .{
                .member_count = owned_members.len,
                .available_count = available_count,
                .total_plays = total_plays,
            },
            .media = .{ .artwork = value.legacy_artwork orelse firstArtwork(owned_members) },
            .sources = value.sources,
            .projection = value.projection,
        };
    }
};

/// Same fallback the summaries use: the first available member, by position, that has artwork.
fn firstArtwork(members: []const verified_list.Member) ?@import("../domain/track.zig").Artwork {
    for (members) |member| if (member.track) |value| if (value.media.artwork) |artwork| return artwork;
    return null;
}

fn logQueryError(conn: *pg.Conn, message: []const u8, err: anyerror) void {
    if (conn.err) |pg_err|
        std.log.err("{s}: {}: {s}", .{ message, err, pg_err.message })
    else
        std.log.err("{s}: {}", .{ message, err });
}

/// Adapter that presents a wider pg row as though the composed track fields
/// began at column zero. Keeping this tiny boundary avoids a second decoder.
fn shiftedRow(row: anytype, comptime base: usize) ShiftedRow(@TypeOf(row), base) {
    return .{ .row = row };
}

fn ShiftedRow(comptime Row: type, comptime base: usize) type {
    return struct {
        row: Row,
        pub fn get(self: @This(), comptime T: type, index: usize) !T {
            return self.row.get(T, base + index);
        }
    };
}

const Header = struct {
    kind: verified_list.Kind,
    id: []const u8,
    record: verified_list.Record,
    metadata: verified_list.Metadata,
    owner: verified_list.Owner,
    legacy_artwork: ?@import("../domain/track.zig").Artwork,
    sources: verified_list.Sources,
    projection: verified_list.Projection,
};

fn decodeSummary(
    allocator: std.mem.Allocator,
    row: anytype,
    kind: verified_list.Kind,
) !verified_list.Summary {
    const header = try decodeHeader(allocator, row, kind, null);
    const member_count = try nonnegativeUsize(try row.get(i64, 18));
    const available_count = try nonnegativeUsize(try row.get(i64, 19));
    if (available_count > member_count) return error.CorruptMetrics;
    const total_plays = try row.get(i64, 20);
    if (total_plays < 0) return error.CorruptMetrics;
    const cover = try public_media.canonicalImageOwned(allocator, try duplicateOptional(allocator, try row.get(?[]const u8, 22)));
    if (cover) |url| if (!lexicon_value.validUri(url)) return error.CorruptArtwork;
    return .{
        .object = kind,
        .id = header.id,
        .record = header.record,
        .metadata = header.metadata,
        .owner = header.owner,
        .metrics = .{
            .member_count = member_count,
            .available_count = available_count,
            .total_plays = total_plays,
        },
        .media = .{ .artwork = header.legacy_artwork orelse if (cover) |url| .{ .url = url, .source = .verified_repo } else null },
        .sources = header.sources,
        .projection = header.projection,
    };
}

fn decodeHeader(
    allocator: std.mem.Allocator,
    row: anytype,
    kind: verified_list.Kind,
    expected_uri: ?[]const u8,
) !Header {
    const uri = try duplicate(allocator, try row.get([]const u8, 0));
    if (expected_uri) |expected| {
        if (!std.mem.eql(u8, uri, expected)) return error.CorruptListUri;
    }
    const parsed = zat.AtUri.parse(uri) orelse return error.CorruptListUri;
    const owner_did = try duplicate(allocator, try row.get([]const u8, 2));
    const collection = try duplicate(allocator, try row.get([]const u8, 3));
    const rkey = try duplicate(allocator, try row.get([]const u8, 4));
    if (!std.mem.eql(u8, parsed.authority(), owner_did) or
        !std.mem.eql(u8, parsed.collection() orelse return error.CorruptListUri, collection) or
        !std.mem.eql(u8, parsed.rkey() orelse return error.CorruptListUri, rkey))
        return error.CorruptListUri;
    const record_cid = try duplicate(allocator, try row.get([]const u8, 1));
    try validateCid(allocator, record_cid, zat.cbor.Codec.dag_cbor);
    const commit_cid = try duplicate(allocator, try row.get([]const u8, 8));
    try validateCid(allocator, commit_cid, zat.cbor.Codec.dag_cbor);
    const commit_rev = try duplicate(allocator, try row.get([]const u8, 9));
    const indexed_at_us = try row.get(i64, 10);
    if (zat.Tid.parse(commit_rev) == null or indexed_at_us < 0)
        return error.CorruptProof;

    const handle = try duplicateOptional(allocator, try row.get(?[]const u8, 11));
    const display_name = try duplicateOptional(allocator, try row.get(?[]const u8, 12));
    const avatar = try duplicateOptional(allocator, try row.get(?[]const u8, 13));
    if ((handle == null) != (display_name == null)) return error.CorruptOwnerProfile;
    if (handle) |value| {
        if (zat.Handle.parse(value) == null) return error.CorruptOwnerProfile;
    } else if (avatar != null) return error.CorruptOwnerProfile;
    const authored_avatar = try row.get(bool, 14);
    if (authored_avatar and avatar == null) return error.CorruptOwnerProfile;
    const account_source = try parseAccountSource(try row.get([]const u8, 15));
    const cover_blob_cid = try duplicateOptional(allocator, try row.get(?[]const u8, 16));
    if (cover_blob_cid) |cid| try validateCid(allocator, cid, zat.cbor.Codec.raw);
    const legacy_cover = try duplicateOptional(allocator, try row.get(?[]const u8, 17));
    const id = try allocator.alloc(u8, switch (kind) {
        .album => album_id.encodedLength(uri),
        .playlist => playlist_id.encodedLength(uri),
    });
    _ = switch (kind) {
        .album => try album_id.encode(id, uri),
        .playlist => try playlist_id.encode(id, uri),
    };
    return .{
        .kind = kind,
        .id = id,
        .record = .{ .uri = uri, .cid = record_cid, .collection = collection, .rkey = rkey },
        .metadata = .{
            .name = try duplicateOptional(allocator, try row.get(?[]const u8, 5)),
            .cover_blob_cid = cover_blob_cid,
            .created_at = try duplicate(allocator, try row.get([]const u8, 6)),
            .updated_at = try duplicateOptional(allocator, try row.get(?[]const u8, 7)),
        },
        .owner = .{
            .did = owner_did,
            .profile = if (handle) |present_handle| .{
                .handle = present_handle,
                .display_name = display_name.?,
                .avatar_url = avatar,
            } else null,
        },
        .legacy_artwork = if (legacy_cover) |url| .{ .url = url, .source = .legacy_projection } else null,
        .sources = .{
            .owner_profile = if (handle == null) .derived else if (authored_avatar) .mixed else .legacy_projection,
            .metrics = .derived,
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

fn nonnegativeUsize(value: i64) !usize {
    if (value < 0) return error.CorruptMetrics;
    return std.math.cast(usize, value) orelse error.CorruptMetrics;
}

fn validateRecordUri(uri: []const u8, expected_collection: []const u8) !void {
    const parsed = zat.AtUri.parse(uri) orelse return error.CorruptMemberUri;
    if (zat.Did.parse(parsed.authority()) == null or parsed.rkey() == null or
        !std.mem.eql(u8, parsed.collection() orelse return error.CorruptMemberUri, expected_collection))
        return error.CorruptMemberUri;
}

fn validateCid(allocator: std.mem.Allocator, value: []const u8, codec: u64) !void {
    const parsed = try zat.Cid.fromString(allocator, value);
    defer allocator.free(parsed.raw);
    if (parsed.codec() != codec) return error.CorruptCid;
}

fn duplicate(allocator: std.mem.Allocator, value: []const u8) ![]const u8 {
    return allocator.dupe(u8, value);
}

fn duplicateOptional(allocator: std.mem.Allocator, value: ?[]const u8) !?[]const u8 {
    return if (value) |present| try duplicate(allocator, present) else null;
}

const header_columns =
    \\  records.record_uri,
    \\  records.record_cid,
    \\  records.owner_did,
    \\  records.collection,
    \\  records.rkey,
    \\  records.name,
    \\  records.record_created_at,
    \\  records.record_updated_at,
    \\  records.commit_cid,
    \\  records.commit_rev,
    \\  records.indexed_at_us,
    \\  lower(owner_a.handle),
    \\  owner_a.display_name,
    \\  CASE WHEN owner_a.avatar_url IS NOT NULL AND owner_p.avatar LIKE 'https://cdn.bsky.app/img/avatar/plain/%' THEN owner_a.avatar_url ELSE COALESCE(NULLIF(owner_p.avatar, ''), owner_a.avatar_url) END,
    \\  owner_p.avatar IS NOT NULL AND owner_p.avatar <> '' AND (owner_a.avatar_url IS NULL OR owner_p.avatar NOT LIKE 'https://cdn.bsky.app/img/avatar/plain/%'),
    \\  owner_aa.evidence_source,
    \\  records.cover_blob_cid,
    \\  legacy_cover.cover_url
;

const collection_joins =
    \\FROM plyr_index.list_records AS records
    \\LEFT JOIN plyr_index.legacy_album_covers AS legacy_cover
    \\  ON records.list_type = 'album' AND legacy_cover.record_uri = records.record_uri
    \\JOIN plyr_index.account_availability AS owner_aa
    \\  ON owner_aa.repo_did = records.owner_did AND owner_aa.available
    \\  -- kept off listings by a moderator (postgres_log.zig); its page still works
    \\  AND NOT EXISTS (SELECT 1 FROM plyr_index.list_policies AS list_pol
    \\    WHERE list_pol.record_uri = records.record_uri AND list_pol.moderation_decision = 'exclude')
    \\LEFT JOIN plyr_index.actor_identities AS owner_a
    \\  ON owner_a.did = records.owner_did
    \\LEFT JOIN plyr_index.profile_records AS owner_p
    \\  ON owner_p.owner_did = records.owner_did AND owner_p.collection = $2
    \\  AND owner_p.rkey = 'self' AND NOT owner_p.deleted
    \\LEFT JOIN plyr_index.list_members AS members
    \\  ON members.list_uri = records.record_uri
    \\LEFT JOIN plyr_index.track_policies AS pol
    \\  ON pol.record_uri = members.track_uri
    \\LEFT JOIN plyr_index.track_records AS v
    \\  ON v.record_uri = members.track_uri
    \\  AND NOT v.deleted AND COALESCE(pol.visibility, 'public') <> 'private'
    \\  AND (v.support_gate_type IS NULL OR v.audio_space IS NOT NULL)
    \\  AND pol.moderation_decision IS DISTINCT FROM 'exclude'
    \\  AND (
    \\    pol.moderation_decision IS NOT DISTINCT FROM 'allow'
    \\    OR NOT (
    \\      v.self_labels && ARRAY['copyright-violation']::text[]
    \\      OR COALESCE(pol.operator_labels, '[]'::jsonb) ?| ARRAY['copyright-violation']
    \\    )
    \\  )
    \\LEFT JOIN plyr_index.account_availability AS aa
    \\  ON aa.repo_did = v.owner_did AND aa.available
    \\LEFT JOIN plyr_index.actor_identities AS a ON a.did = v.owner_did
    \\LEFT JOIN plyr_index.track_metrics AS metrics
    \\  ON metrics.record_uri = v.record_uri
;

const collection_select = "SELECT\n" ++ header_columns ++ "\n" ++
    \\  , count(members.position)::bigint
    \\  , count(v.record_uri) FILTER (WHERE aa.repo_did IS NOT NULL AND a.did IS NOT NULL)::bigint
    \\  , COALESCE(sum(COALESCE(metrics.play_count, 0)) FILTER (
    \\      WHERE aa.repo_did IS NOT NULL AND a.did IS NOT NULL
    \\    ), 0)::bigint
    \\  , records.record_created_at_us
    \\  , (array_agg(v.image_url ORDER BY members.position) FILTER (WHERE v.image_url IS NOT NULL AND aa.repo_did IS NOT NULL AND a.did IS NOT NULL))[1]
;

const collection_where =
    \\WHERE records.collection = $1 AND records.list_type = $3
    \\  AND ($4::text IS NULL OR records.owner_did = $4) AND NOT records.deleted
    \\  AND records.record_created_at_us IS NOT NULL
;

const collection_group =
    \\GROUP BY records.record_uri, owner_aa.evidence_source, owner_a.did, owner_p.record_uri, legacy_cover.record_uri
;

const collection_query = collection_select ++ "\n" ++ collection_joins ++ "\n" ++
    collection_where ++ "\n" ++ collection_group ++ "\n" ++
    \\ORDER BY records.record_created_at_us DESC, records.record_uri DESC
    \\LIMIT $5::bigint
;

const collection_after_query = collection_select ++ "\n" ++ collection_joins ++ "\n" ++
    collection_where ++ "\n" ++
    \\  AND (
    \\    records.record_created_at_us < $5::bigint
    \\    OR (records.record_created_at_us = $5::bigint
    \\      AND records.record_uri < $6)
    \\  )
++ "\n" ++ collection_group ++ "\n" ++
    \\ORDER BY records.record_created_at_us DESC, records.record_uri DESC
    \\LIMIT $7::bigint
;

const detail_query = "SELECT\n" ++ header_columns ++ "\n" ++
    \\  , members.position
    \\  , members.track_uri
    \\  , members.track_cid
    \\  , (v.record_uri IS NOT NULL AND aa.repo_did IS NOT NULL AND a.did IS NOT NULL)
    \\  ,
++ composed_track.projected_columns ++ "\n" ++
    \\FROM plyr_index.list_records AS records
    \\LEFT JOIN plyr_index.legacy_album_covers AS legacy_cover
    \\  ON records.list_type = 'album' AND legacy_cover.record_uri = records.record_uri
    \\JOIN plyr_index.account_availability AS owner_aa
    \\  ON owner_aa.repo_did = records.owner_did AND owner_aa.available
    \\LEFT JOIN plyr_index.actor_identities AS owner_a
    \\  ON owner_a.did = records.owner_did
    \\LEFT JOIN plyr_index.profile_records AS owner_p
    \\  ON owner_p.owner_did = records.owner_did AND owner_p.collection = $4
    \\  AND owner_p.rkey = 'self' AND NOT owner_p.deleted
    \\LEFT JOIN plyr_index.list_members AS members
    \\  ON members.list_uri = records.record_uri
    \\LEFT JOIN plyr_index.track_policies AS pol
    \\  ON pol.record_uri = members.track_uri
    \\LEFT JOIN plyr_index.track_records AS v
    \\  ON v.record_uri = members.track_uri
    \\  AND v.collection = $3 AND NOT v.deleted
    \\  AND COALESCE(pol.visibility, 'public') <> 'private'
    \\  AND (v.support_gate_type IS NULL OR v.audio_space IS NOT NULL)
    \\  AND pol.moderation_decision IS DISTINCT FROM 'exclude'
    \\  AND (
    \\    pol.moderation_decision IS NOT DISTINCT FROM 'allow'
    \\    OR NOT (
    \\      v.self_labels && ARRAY['copyright-violation']::text[]
    \\      OR COALESCE(pol.operator_labels, '[]'::jsonb) ?| ARRAY['copyright-violation']
    \\    )
    \\  )
    \\LEFT JOIN plyr_index.account_availability AS aa
    \\  ON aa.repo_did = v.owner_did AND aa.available
    \\LEFT JOIN plyr_index.track_delivery_origins AS d
    \\  ON d.record_uri = v.record_uri AND d.artifact_cid = v.audio_blob_cid
    \\  AND d.service = 'r2' AND d.verification = 'verified_blob_cid'
    \\LEFT JOIN plyr_index.track_metrics AS metrics
    \\  ON metrics.record_uri = v.record_uri
    \\LEFT JOIN plyr_index.track_like_counts AS like_metrics
    \\  ON like_metrics.collection = $6 AND like_metrics.subject_uri = v.record_uri
    \\LEFT JOIN plyr_index.actor_identities AS a ON a.did = v.owner_did
    \\LEFT JOIN plyr_index.profile_records AS p
    \\  ON p.owner_did = v.owner_did AND p.collection = $4
    \\  AND p.rkey = 'self' AND NOT p.deleted
    \\WHERE records.record_uri = $1 AND records.collection = $2
    \\  AND records.list_type = $5 AND NOT records.deleted
    \\ORDER BY members.position
;

test "a list without its own cover takes the first available member's artwork" {
    const track_domain = @import("../domain/track.zig");
    const bare: track_domain.Track = .{
        .id = "trk_one",
        .record = .{ .uri = "at://did:plc:a/fm.plyr.track/one", .cid = "cid", .revision = null, .collection = "fm.plyr.track", .rkey = "one" },
        .metadata = .{ .title = "one", .description = null, .album = null, .duration_seconds = null, .created_at = "2026-11-17T00:00:00Z" },
        .artist = .{ .did = "did:plc:a", .profile = .{ .handle = "a.example", .display_name = "a", .avatar_url = null } },
        .media = .{ .artifacts = &.{}, .origins = &.{} },
        .access = .{ .visibility = .public, .in_discovery = true, .gate = null, .space_uri = null },
        .moderation = .{ .self_labels = &.{}, .operator_labels = &.{}, .override = null },
        .metrics = .{ .play_count = 0, .like_count = 0 },
        .projection = .{ .indexed_at = "2026-11-18T00:00:00.000000Z", .verification = .verified_repo },
    };
    var covered = bare;
    covered.media.artwork = .{ .url = "https://media.plyr.fm/images/b?did=did:plc:a", .source = .verified_repo };
    const subject: verified_list.Subject = .{ .uri = bare.record.uri, .cid = "cid" };
    const members = [_]verified_list.Member{
        .{ .position = 0, .subject = subject, .availability = .unavailable, .track = null },
        .{ .position = 1, .subject = subject, .availability = .available, .track = bare },
        .{ .position = 2, .subject = subject, .availability = .available, .track = covered },
    };
    try std.testing.expectEqualStrings(covered.media.artwork.?.url, firstArtwork(&members).?.url);
    try std.testing.expect(firstArtwork(members[0..2]) == null);
}
