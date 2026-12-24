//! HTTP surface of plyr's managing-app role: the did:web document that names
//! the service, and the XRPC method a space's PDS calls to ask whether a user
//! may read (or write) a gated space.

const std = @import("std");
const logfire = @import("logfire");
const Exchange = @import("exchange.zig").Exchange;
const bearer = @import("bearer.zig");
const response = @import("response.zig");
const query = @import("../internal/http/query.zig");
const managed_space = @import("../internal/space/managed_space.zig");
const space_access = @import("../internal/space/access.zig");
const network_module = @import("../internal/space/network.zig");
const Network = network_module.Network;
const AccessIndex = @import("../internal/space/access_index.zig").PostgresAccessIndex;
const Caches = network_module.Caches;

pub fn didDocument(
    request: *Exchange,
    allocator: std.mem.Allocator,
    config: managed_space.Config,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    // api.plyr.fm is plyr's public name; every other host (api.next.plyr.fm, fly.dev) is the managing app
    if (try config.publicDocument(allocator, request.header("host") orelse "")) |doc| return response.json(request, .ok, doc, request_id, cors);
    try response.json(request, .ok, try config.didDocument(allocator), request_id, cors);
}

/// `com.atproto.managedspace.checkAccess` query: `repo` is absent for a
/// read with no delegation token (an app syncing as itself), `clientId` is
/// absent for writes and whenever no attestation was presented.
const Params = struct {
    space: managed_space.SpaceUri,
    repo: ?[]const u8,
    client_id: ?[]const u8,
};

fn parseParams(allocator: std.mem.Allocator, target: []const u8) !Params {
    var space: ?[]const u8 = null;
    var repo: ?[]const u8 = null;
    var client_id: ?[]const u8 = null;
    var pairs = query.Iterator.init(allocator, target);
    while (try pairs.next()) |pair| {
        const slot = if (std.mem.eql(u8, pair.name, "space"))
            &space
        else if (std.mem.eql(u8, pair.name, "repo"))
            &repo
        else if (std.mem.eql(u8, pair.name, "clientId"))
            &client_id
        else
            continue;
        if (slot.* != null) return error.InvalidQuery;
        slot.* = pair.value;
    }
    if (repo) |did| if (@import("zat").Did.parse(did) == null) return error.InvalidQuery;
    return .{
        .space = managed_space.SpaceUri.parse(space orelse return error.InvalidQuery) orelse
            return error.InvalidQuery,
        .repo = repo,
        .client_id = client_id,
    };
}

fn xrpcError(
    request: *Exchange,
    status: std.http.Status,
    comptime name: []const u8,
    comptime message: []const u8,
    request_id: []const u8,
    cors: response.CorsPolicy,
) !void {
    try response.json(request, status, "{\"error\":\"" ++ name ++ "\",\"message\":\"" ++ message ++ "\"}", request_id, cors);
}

pub fn checkAccess(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    config: managed_space.Config,
    /// null only without a database: policies alone then decide
    restrictions: ?space_access.Restrictions,
    /// what checks keep across requests; null reads everything every time
    caches: ?*Caches,
    /// plyr's copy of policies and receipts; null reads every repo live
    index: ?*const AccessIndex,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    const params = parseParams(allocator, request.target) catch {
        try xrpcError(request, .bad_request, "InvalidRequest", "a valid space is required", request_id, cors);
        return;
    };
    const token = bearer.fromRequest(request) orelse {
        try xrpcError(request, .unauthorized, "AuthenticationRequired", "service auth required", request_id, cors);
        return;
    };

    var network = Network.init(io, allocator, config.plc_url);
    defer network.deinit();
    network.caches = caches;
    // the asking PDS is waiting; an answer after this is no answer
    network.deadline_ns = std.Io.Clock.awake.now(io).nanoseconds + 10 * std.time.ns_per_s;

    const now = std.Io.Timestamp.now(io, .real).toSeconds();
    const managing_app = try config.managingApp(allocator);
    managed_space.verifyServiceAuth(allocator, now, token, managing_app, params.space.authority, network.keys()) catch |first| switch (first) {
        // a cached key may have rotated: read the authority's document again once
        error.BadSignature => if (network.forget(params.space.authority))
            managed_space.verifyServiceAuth(allocator, now, token, managing_app, params.space.authority, network.keys())
        else
            first,
        else => first,
    } catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.BadAudience => {
            try xrpcError(request, .unauthorized, "BadJwtAudience", "jwt audience does not match the managing app", request_id, cors);
            return;
        },
        error.BadMethod => {
            try xrpcError(request, .unauthorized, "BadJwtLexiconMethod", "jwt lxm does not match", request_id, cors);
            return;
        },
        error.Expired => {
            try xrpcError(request, .unauthorized, "JwtExpired", "jwt expired", request_id, cors);
            return;
        },
        else => {
            std.log.info("checkAccess auth rejected: {s}", .{@errorName(err)});
            try xrpcError(request, .unauthorized, "AuthenticationRequired", "invalid service auth", request_id, cors);
            return;
        },
    };

    // An app syncing as itself: plyr's own syncer may read plyr's audio spaces,
    // and nothing else reads without an account. Every other type plyr manages
    // (only-you playlists) is read by its authority alone, never synced.
    const repo = params.repo orelse {
        const ours = anonymousReadAllowed(config, params);
        if (!ours) std.log.info("checkAccess: refused an anonymous read for client {s}", .{params.client_id orelse "(none)"});
        try response.json(request, .ok, if (ours) "{\"read\":true,\"write\":false}" else "{\"read\":false,\"write\":false}", request_id, cors);
        return;
    };

    var core: space_access.Core = .{
        .space_type = config.space_type,
        .policy_collection = config.policy_collection,
        .policies = network.policies(),
        .evidence = network.evidence(),
        .restrictions = restrictions,
    };
    // plyr's copy answers a yes without waiting on anyone's PDS. It can lag
    // the repos by a moment (a purchase just made), so short of a yes the
    // repos are read live. Anything short of a definite yes is no.
    network.index = index;
    var read = try decideTraced(allocator, &core, params.space, repo, if (index != null) "copy" else "live");
    if (!read and network.index != null) {
        network.index = null;
        read = try decideTraced(allocator, &core, params.space, repo, "live");
    }
    const write = try decide(allocator, &core, params.space, repo, .write);
    const body = try allocator.print("{{\"read\":{},\"write\":{}}}", .{ read, write });
    try response.json(request, .ok, body, request_id, cors);
}

fn anonymousReadAllowed(config: managed_space.Config, params: Params) bool {
    if (!std.mem.eql(u8, params.space.space_type, config.space_type)) return false;
    const id = config.sync_client_id orelse return false;
    const asked = params.client_id orelse return false;
    return std.mem.eql(u8, id, asked);
}

fn decideTraced(allocator: std.mem.Allocator, core: *space_access.Core, space: managed_space.SpaceUri, repo: []const u8, source: []const u8) !bool {
    const span = logfire.span("space.decide", .{ .source = source });
    defer span.end();
    return decide(allocator, core, space, repo, .read);
}

fn decide(allocator: std.mem.Allocator, core: *space_access.Core, space: managed_space.SpaceUri, repo: []const u8, access: managed_space.Access) !bool {
    return core.decider().decide(allocator, .{ .space = space, .user = repo, .access = access }) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => {
            std.log.warn("access check failed: {s}", .{@errorName(err)});
            return false;
        },
    };
}

test "checkAccess params" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const params = try parseParams(arena, "/xrpc/x?space=at%3Aspace%2Fdid%3Aplc%3Aartist%2Ffm.plyr.next.audio%2Fsupporters&repo=did:plc:fan&clientId=https%3A%2F%2Fplyr.fm");
    try std.testing.expectEqualStrings("did:plc:artist", params.space.authority);
    try std.testing.expectEqualStrings("did:plc:fan", params.repo.?);
    try std.testing.expectEqualStrings("https://plyr.fm", params.client_id.?);
    const anonymous = try parseParams(arena, "/xrpc/x?space=at:space/did:plc:a/fm.plyr.next.audio/s&clientId=https%3A%2F%2Fapi.next.plyr.fm%2Foauth%2Fspace-sync%2Fclient-metadata.json");
    try std.testing.expect(anonymous.repo == null);
    try std.testing.expectEqualStrings("https://api.next.plyr.fm/oauth/space-sync/client-metadata.json", anonymous.client_id.?);
    try std.testing.expectError(error.InvalidQuery, parseParams(arena, "/xrpc/x?repo=did:plc:fan"));
    try std.testing.expectError(error.InvalidQuery, parseParams(arena, "/xrpc/x?space=at:space/did:plc:a/fm.plyr.next.audio/s&repo=nope"));
    try std.testing.expectError(error.InvalidQuery, parseParams(arena, "/xrpc/x?space=at:space/did:plc:a/fm.plyr.next.audio/s&repo=did:plc:b&repo=did:plc:c"));
}

test "only plyr's syncer reads without an account, and only audio spaces" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    const config: managed_space.Config = .{
        .service_did = "did:web:api.plyr.fm",
        .service_id = "plyr_space",
        .service_endpoint = "https://api.plyr.fm",
        .space_type = "fm.plyr.next.audio",
        .sync_client_id = "https://api.plyr.fm/oauth/space-sync/client-metadata.json",
    };
    const audio = try parseParams(arena, "/xrpc/x?space=at:space/did:plc:a/fm.plyr.next.audio/s&clientId=https%3A%2F%2Fapi.plyr.fm%2Foauth%2Fspace-sync%2Fclient-metadata.json");
    try std.testing.expect(anonymousReadAllowed(config, audio));
    const playlist = try parseParams(arena, "/xrpc/x?space=at:space/did:plc:a/fm.plyr.next.playlist/s&clientId=https%3A%2F%2Fapi.plyr.fm%2Foauth%2Fspace-sync%2Fclient-metadata.json");
    try std.testing.expect(!anonymousReadAllowed(config, playlist));
    const stranger = try parseParams(arena, "/xrpc/x?space=at:space/did:plc:a/fm.plyr.next.audio/s&clientId=https%3A%2F%2Fevil.example");
    try std.testing.expect(!anonymousReadAllowed(config, stranger));
}
