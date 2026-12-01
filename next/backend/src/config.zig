const std = @import("std");
const ManagedSpace = @import("internal/space/managed_space.zig").Config;
const ClientSigner = @import("internal/oauth/client_signer.zig").Config;
const SpaceSync = @import("internal/space/sync_oauth.zig").Config;
const policyCollection = @import("internal/space/access.zig").policyCollection;
const zat = @import("zat");

pub const Role = enum {
    jams,
    account_reconciler,
    api,
    catalog_reconciler,
    ingester,
    mirror,
    repair,
    space_consumer,

    pub fn parse(value: []const u8) !Role {
        return std.meta.stringToEnum(Role, value) orelse error.InvalidRole;
    }
};

pub const SpaceConsumer = struct {
    stream_host: []const u8,
};

pub const IndexMode = enum {
    required,
    disabled,

    pub fn parse(value: []const u8) !IndexMode {
        return std.meta.stringToEnum(IndexMode, value) orelse error.InvalidIndexMode;
    }
};

pub const Config = struct {
    role: Role,
    port: u16,
    database_url: ?[]const u8,
    database_role: ?[]const u8,
    index_mode: IndexMode,
    database_pool_size: u16,
    redis_url: ?[]const u8,
    max_connections: u16,
    handler_threads: u16,
    request_timeout_s: u32,
    keepalive_timeout_s: u32,
    track_collection: []const u8,
    list_collection: []const u8,
    profile_collection: []const u8,
    like_collection: []const u8,
    comment_collection: []const u8,
    cors_allowed_origins: []const u8,
    repair_did: ?[]const u8,
    /// Comma-separated jetstream hostnames, tried in order (zat stream first).
    stream_hosts: []const u8,
    /// relay origin for catalog discovery via listReposByCollection; null
    /// reconciles only DIDs the projection already knows
    discovery_relay: ?[]const u8,
    /// plyr's managing-app identity for gated-audio spaces; null disables
    /// the did:web document and checkUserAccess.
    managed_space: ?ManagedSpace,
    /// confidential web client authentication; null serves no jwks and
    /// signs nothing, so the web app can only run as a public client.
    oauth_signer: ?ClientSigner,
    /// where MODE=space_consumer reads plyr's space-stream
    space_consumer: ?SpaceConsumer,
    /// the sync account's OAuth client: the api runs its sign-in, the
    /// consumer mints delegation tokens with the session it leaves
    space_sync: ?SpaceSync,
    account_check_interval_us: i64,
    account_check_retry_us: i64,
    account_check_lease_us: i64,
    account_check_seed_us: i64,
    account_check_idle_ms: i64,

    pub fn fromEnvironment() !Config {
        // A Fly process group named after a role (e.g. `ingester`) selects
        // that role, so one app can run the api and its workers from one
        // image; otherwise MODE decides (the default `app` group is the api).
        const process_role: ?Role = if (getenv("FLY_PROCESS_GROUP")) |group|
            Role.parse(group) catch null
        else
            null;
        const role = process_role orelse
            try Role.parse(getenv("MODE") orelse return error.RoleRequired);
        const port_value = getenv("PORT") orelse "8001";
        const track_collection = getenv("TRACK_COLLECTION_NSID") orelse
            return error.TrackCollectionRequired;
        if (zat.Nsid.parse(track_collection) == null) return error.InvalidTrackCollection;
        const list_collection = getenv("LIST_COLLECTION_NSID") orelse
            return error.ListCollectionRequired;
        if (zat.Nsid.parse(list_collection) == null) return error.InvalidListCollection;
        const profile_collection = getenv("PROFILE_COLLECTION_NSID") orelse
            return error.ProfileCollectionRequired;
        if (zat.Nsid.parse(profile_collection) == null) return error.InvalidProfileCollection;
        const like_collection = getenv("LIKE_COLLECTION_NSID") orelse
            return error.LikeCollectionRequired;
        if (zat.Nsid.parse(like_collection) == null) return error.InvalidLikeCollection;
        // comments share the like namespace (fm.plyr.like → fm.plyr.comment)
        // unless set, so existing deployments need no new variable
        const comment_collection = getenv("COMMENT_COLLECTION_NSID") orelse
            try siblingCollection(&comment_collection_buffer, like_collection, "comment");
        if (zat.Nsid.parse(comment_collection) == null) return error.InvalidCommentCollection;
        try validateDistinctCollections(.{
            track_collection,
            list_collection,
            profile_collection,
            like_collection,
            comment_collection,
        });
        const index_mode = try IndexMode.parse(getenv("INDEX_MODE") orelse "required");
        // Fly gives every machine in an app the app's secrets, and a secret
        // wins over `machine run --env`. Workers that must write (reconcilers,
        // ingester, repair) therefore read their own variable first, so a
        // least-privilege api DATABASE_URL secret cannot shadow them.
        const database_url = if (role == .api)
            getenv("DATABASE_URL")
        else
            getenv("WORKER_DATABASE_URL") orelse getenv("DATABASE_URL");
        if (index_mode == .required and database_url == null) return error.DatabaseUrlRequired;
        const database_role = getenv("DATABASE_ROLE");
        if (database_role) |value| {
            if (database_url == null) return error.DatabaseRoleWithoutDatabase;
            try validateDatabaseRole(value);
        }
        const repair_did = getenv("INGEST_REPAIR_DID");
        if (role == .repair) {
            if (database_url == null or index_mode != .required)
                return error.RepairDatabaseRequired;
            if (repair_did == null) return error.RepairDidRequired;
            if (zat.Did.parse(repair_did.?) == null) return error.InvalidRepairDid;
        }
        if (role == .ingester and (database_url == null or index_mode != .required))
            return error.IngesterDatabaseRequired;
        if (role == .account_reconciler and (database_url == null or index_mode != .required))
            return error.AccountReconcilerDatabaseRequired;
        if (role == .mirror and (database_url == null or index_mode != .required))
            return error.MirrorDatabaseRequired;
        if (role == .catalog_reconciler and (database_url == null or index_mode != .required))
            return error.CatalogReconcilerDatabaseRequired;
        const space_consumer: ?SpaceConsumer = if (role == .space_consumer) blk: {
            if (database_url == null or index_mode != .required) return error.SpaceConsumerDatabaseRequired;
            if (getenv("SPACE_SERVICE_DID") == null) return error.SpaceServiceDidRequired;
            break :blk .{
                .stream_host = getenv("SPACE_STREAM_HOST") orelse return error.SpaceStreamHostRequired,
            };
        } else null;
        const oauth_signer = try oauthSigner();
        const space_sync = try spaceSync(oauth_signer);
        if (space_consumer != null and space_sync == null) return error.SpaceSyncRequired;

        return .{
            .role = role,
            .port = std.fmt.parseInt(u16, port_value, 10) catch return error.InvalidPort,
            .database_url = database_url,
            .database_role = database_role,
            .index_mode = index_mode,
            .database_pool_size = try parsePositiveU16(getenv("DATABASE_POOL_SIZE") orelse "8"),
            .redis_url = getenv("DOCKET_URL"),
            .max_connections = try parsePositiveU16(getenv("MAX_CONNECTIONS") orelse "1024"),
            .handler_threads = try parsePositiveU16(getenv("HANDLER_THREADS") orelse "64"),
            .request_timeout_s = try parsePositiveU32(getenv("REQUEST_TIMEOUT_SECONDS") orelse "10"),
            .keepalive_timeout_s = try parsePositiveU32(getenv("KEEPALIVE_TIMEOUT_SECONDS") orelse "75"),
            .track_collection = track_collection,
            .list_collection = list_collection,
            .profile_collection = profile_collection,
            .like_collection = like_collection,
            .comment_collection = comment_collection,
            .cors_allowed_origins = getenv("CORS_ALLOWED_ORIGINS") orelse "",
            .repair_did = repair_did,
            .discovery_relay = getenv("CATALOG_DISCOVERY_RELAY"),
            .stream_hosts = getenv("INGEST_STREAM_HOSTS") orelse
                "stream.waow.tech,jetstream1.us-east.bsky.network,jetstream2.us-east.bsky.network,jetstream1.us-west.bsky.network,jetstream2.us-west.bsky.network",
            .managed_space = if (getenv("SPACE_SERVICE_DID")) |did| .{
                .service_did = did,
                .service_id = getenv("SPACE_SERVICE_ID") orelse "plyr_space",
                .service_endpoint = getenv("SPACE_SERVICE_ENDPOINT") orelse
                    return error.SpaceServiceEndpointRequired,
                .space_type = getenv("SPACE_TYPE_NSID") orelse "fm.plyr.next.audio",
                // lives as long as the process
                .policy_collection = try policyCollection(std.heap.page_allocator, track_collection),
                .plc_url = getenv("PLC_DIRECTORY_URL") orelse "https://plc.directory",
                .sync_reader = getenv("SPACE_SYNC_DID"),
            } else null,
            .space_consumer = space_consumer,
            .space_sync = space_sync,
            .oauth_signer = oauth_signer,
            .account_check_interval_us = try parseSecondsMicros(
                getenv("ACCOUNT_CHECK_INTERVAL_SECONDS") orelse "21600",
            ),
            .account_check_retry_us = try parseSecondsMicros(
                getenv("ACCOUNT_CHECK_RETRY_SECONDS") orelse "300",
            ),
            .account_check_lease_us = try parseSecondsMicros(
                getenv("ACCOUNT_CHECK_LEASE_SECONDS") orelse "120",
            ),
            .account_check_seed_us = try parseSecondsMicros(
                getenv("ACCOUNT_CHECK_SEED_SECONDS") orelse "300",
            ),
            .account_check_idle_ms = try parsePositiveI64(
                getenv("ACCOUNT_CHECK_IDLE_MILLISECONDS") orelse "1000",
            ),
        };
    }
};

/// OAUTH_CLIENT_SIGNING_KEY is a hex P-256 secret (32 bytes); its public half
/// is served at /oauth/jwks.json. Rotating it ends every confidential session,
/// since the AS binds each session to the key that started it.
fn oauthSigner() !?ClientSigner {
    const key = getenv("OAUTH_CLIENT_SIGNING_KEY") orelse return null;
    const client_id = getenv("OAUTH_CONFIDENTIAL_CLIENT_ID") orelse
        return error.OauthConfidentialClientIdRequired;
    if (!std.mem.startsWith(u8, client_id, "https://")) return error.InvalidOauthConfidentialClientId;
    const origin = getenv("OAUTH_SIGNER_ORIGIN") orelse return error.OauthSignerOriginRequired;
    if (!std.mem.startsWith(u8, origin, "https://") or std.mem.endsWith(u8, origin, "/"))
        return error.InvalidOauthSignerOrigin;
    return .{
        .client_id = client_id,
        .origin = origin,
        .keypair = try ClientSigner.parseSecretKey(key),
    };
}

/// SPACE_SYNC_DID turns on the sync account's OAuth client. It authenticates
/// with the confidential client's key and serves its metadata from
/// SPACE_SYNC_CLIENT_ORIGIN (the api's public origin).
fn spaceSync(signer: ?ClientSigner) !?SpaceSync {
    const did = getenv("SPACE_SYNC_DID") orelse return null;
    if (zat.Did.parse(did) == null) return error.InvalidSpaceSyncDid;
    const origin = getenv("SPACE_SYNC_CLIENT_ORIGIN") orelse return error.SpaceSyncClientOriginRequired;
    if (!std.mem.startsWith(u8, origin, "https://") or std.mem.endsWith(u8, origin, "/"))
        return error.InvalidSpaceSyncClientOrigin;
    return .{
        .origin = origin,
        .did = did,
        .handle = getenv("SPACE_SYNC_HANDLE") orelse return error.SpaceSyncHandleRequired,
        .pds = getenv("SPACE_SYNC_PDS") orelse return error.SpaceSyncPdsRequired,
        .space_type = getenv("SPACE_TYPE_NSID") orelse "fm.plyr.next.audio",
        .keypair = (signer orelse return error.SpaceSyncNeedsClientSigningKey).keypair,
    };
}

fn getenv(name: [*:0]const u8) ?[]const u8 {
    const value = std.c.getenv(name) orelse return null;
    return std.mem.span(value);
}

fn parsePositiveUsize(value: []const u8) !usize {
    const parsed = std.fmt.parseInt(usize, value, 10) catch return error.InvalidPositiveInteger;
    if (parsed == 0) return error.InvalidPositiveInteger;
    return parsed;
}

fn parsePositiveU16(value: []const u8) !u16 {
    const parsed = std.fmt.parseInt(u16, value, 10) catch return error.InvalidPositiveInteger;
    if (parsed == 0) return error.InvalidPositiveInteger;
    return parsed;
}

fn parsePositiveU32(value: []const u8) !u32 {
    const parsed = std.fmt.parseInt(u32, value, 10) catch return error.InvalidPositiveInteger;
    if (parsed == 0) return error.InvalidPositiveInteger;
    return parsed;
}

fn parsePositiveI64(value: []const u8) !i64 {
    const parsed = std.fmt.parseInt(i64, value, 10) catch return error.InvalidPositiveInteger;
    if (parsed <= 0) return error.InvalidPositiveInteger;
    return parsed;
}

fn parseSecondsMicros(value: []const u8) !i64 {
    const seconds = std.fmt.parseInt(i64, value, 10) catch return error.InvalidPositiveInteger;
    if (seconds <= 0) return error.InvalidPositiveInteger;
    return std.math.mul(i64, seconds, std.time.us_per_s) catch
        error.InvalidPositiveInteger;
}

fn validateDatabaseRole(value: []const u8) !void {
    if (value.len == 0 or value.len > 63) return error.InvalidDatabaseRole;
    if (!(std.ascii.isLower(value[0]) or value[0] == '_'))
        return error.InvalidDatabaseRole;
    for (value[1..]) |byte| {
        if (!(std.ascii.isLower(byte) or std.ascii.isDigit(byte) or byte == '_'))
            return error.InvalidDatabaseRole;
    }
}

/// Process-lifetime storage for a collection derived from another.
var comment_collection_buffer: [317]u8 = undefined;

/// The collection named `name` beside `collection`: fm.plyr.like → fm.plyr.comment.
fn siblingCollection(buffer: []u8, collection: []const u8, name: []const u8) ![]const u8 {
    const dot = std.mem.lastIndexOfScalar(u8, collection, '.') orelse return error.InvalidCommentCollection;
    return std.fmt.bufPrint(buffer, "{s}.{s}", .{ collection[0..dot], name }) catch error.InvalidCommentCollection;
}

fn validateDistinctCollections(collections: [5][]const u8) !void {
    for (collections, 0..) |collection, index| {
        for (collections[0..index]) |prior| {
            if (std.mem.eql(u8, collection, prior)) return error.DuplicateCollection;
        }
    }
}

test "comments default to the like collection's namespace" {
    var buffer: [317]u8 = undefined;
    try std.testing.expectEqualStrings("fm.plyr.comment", try siblingCollection(&buffer, "fm.plyr.like", "comment"));
    try std.testing.expectEqualStrings("fm.plyr.dev.comment", try siblingCollection(&buffer, "fm.plyr.dev.like", "comment"));
    try std.testing.expectError(error.InvalidCommentCollection, siblingCollection(&buffer, "like", "comment"));
}

test "process roles are explicit" {
    try std.testing.expectEqual(Role.api, try Role.parse("api"));
    try std.testing.expectEqual(Role.account_reconciler, try Role.parse("account_reconciler"));
    try std.testing.expectEqual(Role.catalog_reconciler, try Role.parse("catalog_reconciler"));
    try std.testing.expectEqual(Role.repair, try Role.parse("repair"));
    try std.testing.expectEqual(Role.ingester, try Role.parse("ingester"));
    try std.testing.expectError(error.InvalidRole, Role.parse("worker"));
    try std.testing.expectError(error.InvalidRole, Role.parse("all"));
}

test "index mode and connection bounds are explicit" {
    try std.testing.expectEqual(IndexMode.required, try IndexMode.parse("required"));
    try std.testing.expectEqual(IndexMode.disabled, try IndexMode.parse("disabled"));
    try std.testing.expectError(error.InvalidIndexMode, IndexMode.parse("optional"));
    try std.testing.expectEqual(@as(usize, 128), try parsePositiveUsize("128"));
    try std.testing.expectEqual(@as(u16, 16), try parsePositiveU16("16"));
    try std.testing.expectEqual(@as(i64, 6_000_000), try parseSecondsMicros("6"));
    try std.testing.expectError(error.InvalidPositiveInteger, parsePositiveUsize("0"));
    try std.testing.expectError(error.InvalidPositiveInteger, parsePositiveU16("65536"));
}

test "database role expectations use unquoted PostgreSQL identifiers" {
    try validateDatabaseRole("plyr_zig_canary");
    try validateDatabaseRole("_service2");
    try std.testing.expectError(error.InvalidDatabaseRole, validateDatabaseRole(""));
    try std.testing.expectError(error.InvalidDatabaseRole, validateDatabaseRole("Owner"));
    try std.testing.expectError(error.InvalidDatabaseRole, validateDatabaseRole("plyr-zig"));
    try std.testing.expectError(
        error.InvalidDatabaseRole,
        validateDatabaseRole(&@as([64]u8, @splat('a'))),
    );
}

test "record collections are distinct routing keys" {
    try validateDistinctCollections(.{ "a.b.track", "a.b.list", "a.b.profile", "a.b.like", "a.b.comment" });
    try std.testing.expectError(
        error.DuplicateCollection,
        validateDistinctCollections(.{ "a.b.track", "a.b.list", "a.b.profile", "a.b.like", "a.b.track" }),
    );
}
