const std = @import("std");
const zat = @import("zat");
const safe_endpoint = @import("../net/safe_endpoint.zig");
const pinned_tls = @import("../net/pinned_tls.zig");
const service_auth = @import("../atproto/service_auth.zig");

pub const Config = struct {
    audience: []const u8,
    previous_audience: ?[]const u8 = null,
    method: []const u8,
    space_type: []const u8,
    plc_url: []const u8 = "https://plc.directory",
    test_pds_origin: ?[]const u8 = null,
    keys: ?*service_auth.SigningKeys = null,

    /// The DID document for the did:web `host` is, when one of the coordinator's names lives
    /// there (the old jams name on jams.next.plyr.fm; the current one is served by the api).
    pub fn didDocument(self: Config, allocator: std.mem.Allocator, host: []const u8, endpoint: []const u8) !?[]const u8 {
        for ([_]?[]const u8{ self.audience, self.previous_audience }) |candidate| {
            const audience = candidate orelse continue;
            const did = audience[0 .. std.mem.findScalar(u8, audience, '#') orelse audience.len];
            if (!std.mem.startsWith(u8, did, "did:web:") or !std.ascii.eqlIgnoreCase(did["did:web:".len..], host)) continue;
            return try std.json.Stringify.valueAlloc(allocator, .{ .id = did, .service = .{.{ .id = audience[did.len..], .type = "PlyrJamCoordinator", .serviceEndpoint = endpoint }} }, .{});
        }
        return null;
    }

    /// The service-auth half of this config: who the coordinator is and
    /// which method a join token must name.
    pub fn identity(self: Config) service_auth.Resolved {
        return .{ .audience = self.audience, .previous_audience = self.previous_audience, .method = self.method, .plc_url = self.plc_url, .keys = self.keys };
    }
};

pub const Admission = struct {
    actor: []const u8,
    host: []const u8,
    room: []const u8,
    expires_ms: i64,
};

fn identify(allocator: std.mem.Allocator, io: std.Io, config: Config, service: []const u8) !service_auth.Identity {
    return service_auth.verifyResolved(allocator, io, service, config.identity());
}

const queue_prefix = "queue:";

pub fn queueRoom(allocator: std.mem.Allocator, owner: []const u8) ![]const u8 {
    return allocator.print(queue_prefix ++ "{s}", .{owner});
}

pub fn queueOwner(room: []const u8) ?[]const u8 {
    return if (std.mem.startsWith(u8, room, queue_prefix)) room[queue_prefix.len..] else null;
}

pub fn jamRoom(allocator: std.mem.Allocator, config: Config, host: []const u8, key: []const u8) ![]const u8 {
    return allocator.print("at://{s}/space/{s}/{s}", .{ host, config.space_type, key });
}

/// The host and key in a jam room's name.
pub fn jamOf(room: []const u8) ?struct { host: []const u8, key: []const u8 } {
    if (!std.mem.startsWith(u8, room, "at://")) return null;
    var parts = std.mem.splitScalar(u8, room["at://".len..], '/');
    const host = parts.next() orelse return null;
    if (!std.mem.eql(u8, parts.next() orelse "", "space")) return null;
    _ = parts.next() orelse return null;
    return .{ .host = host, .key = parts.next() orelse return null };
}

/// A personal queue belongs to whoever proves the identity; no Space is involved.
pub fn admitOwner(allocator: std.mem.Allocator, io: std.Io, config: Config, service: []const u8) !Admission {
    const now = std.Io.Timestamp.now(io, .real).toSeconds();
    const owner = try identify(allocator, io, config, service);
    return .{ .actor = owner.issuer, .host = owner.issuer, .room = try queueRoom(allocator, owner.issuer), .expires_ms = (now + 600) * 1000 };
}

pub fn admit(allocator: std.mem.Allocator, io: std.Io, config: Config, host: []const u8, key: []const u8, service: []const u8, delegation: []const u8) !Admission {
    if (zat.Did.parse(host) == null or zat.Rkey.parse(key) == null or key.len > 64) return error.InvalidRoom;
    const now = std.Io.Timestamp.now(io, .real).toSeconds();
    var resolver = zat.DidResolver.init(io, allocator);
    defer resolver.deinit();
    resolver.plc_url = config.plc_url;
    const member = try identify(allocator, io, config, service);
    const actor = member.issuer;
    // the PDS form (zds 0.18.3): the delegation names it and authorizeSpaceSync takes it
    const space = try allocator.print("at:space/{s}/{s}/{s}", .{ host, config.space_type, key });
    var delegated = zat.Jwt.parse(allocator, delegation) catch return error.InvalidDelegation;
    defer delegated.deinit();
    if (!std.mem.eql(u8, try tokenType(allocator, delegation), "atproto-space-delegation+jwt") or !std.mem.eql(u8, delegated.payload.iss, actor) or
        !std.mem.eql(u8, delegated.payload.aud, try allocator.print("{s}#atproto_pds", .{host})) or
        delegated.payload.exp <= now or delegated.payload.exp > now + 120) return error.InvalidDelegation;
    delegated.verify(member.public_key) catch return error.InvalidDelegation;
    const claims = try tokenClaims(allocator, delegation);
    if (!std.mem.eql(u8, string(claims, "sub") orelse "", space)) return error.InvalidDelegation;
    var host_document = resolver.resolve(zat.Did.parse(host).?) catch |err| return switch (err) {
        error.DidDocumentIdMismatch => error.InvalidIdentity,
        else => err,
    };
    defer host_document.deinit();
    if (!std.mem.eql(u8, host_document.id, host)) return error.InvalidIdentity;
    const pds = config.test_pds_origin orelse host_document.pdsEndpoint() orelse return error.MissingPds;
    var secret: [32]u8 = undefined;
    io.random(&secret);
    var pair = try zat.Keypair.fromSecretKey(.p256, secret);
    defer std.crypto.secureZero(u8, &pair.secret_key);
    const kid = try pair.did(allocator);
    const body = try std.json.Stringify.valueAlloc(allocator, .{ .space = space, .credentialKey = kid, .delegationToken = delegation }, .{});
    var transport = zat.HttpTransport.init(io, allocator);
    defer transport.deinit();
    const endpoint: ?safe_endpoint.Endpoint = if (config.test_pds_origin == null) try safe_endpoint.resolve(io, allocator, pds) else null;
    defer if (endpoint) |value| value.deinit(allocator);
    if (endpoint != null) try pinned_tls.prepare(io, &transport);
    for ([_][]const u8{ "authorizeSpaceSync", "getSpaceCredential" }, 0..) |method, index| {
        var response = try transport.fetch(.{
            .url = try allocator.print("{s}/xrpc/com.atproto.space.{s}", .{ pds, method }),
            .method = .POST,
            .content_type = "application/json",
            .payload = body,
            .max_response_size = 16 * 1024,
            .on_redirect = .refuse,
            .resolved_connection = if (endpoint) |value| value.connection() else null,
            .deadline_ns = 5 * std.time.ns_per_s,
        });
        defer response.deinit(allocator);
        if (index == 0 and credentialMethodUnknown(allocator, response.status, response.body)) continue;
        if (response.status == .unauthorized or response.status == .forbidden or response.status == .bad_request or response.status == .not_found) return error.AccessDenied;
        if (response.status != .ok) return error.UpstreamUnavailable;
        const result = try std.json.parseFromSliceLeaky(std.json.Value, allocator, response.body, .{});
        const credential = string(result, "credential") orelse return error.InvalidCredential;
        const payload = try tokenClaims(allocator, credential);
        if (!std.mem.eql(u8, string(payload, "iss") orelse "", host) or !std.mem.eql(u8, string(payload, "sub") orelse "", space)) return error.InvalidCredential;
        const cnf = if (payload == .object) payload.object.get("cnf") orelse return error.InvalidCredential else return error.InvalidCredential;
        if (!std.mem.eql(u8, string(cnf, "kid") orelse "", kid)) return error.InvalidCredential;
        const exp = if (payload.object.get("exp")) |value| if (value == .integer) value.integer else return error.InvalidCredential else return error.InvalidCredential;
        if (exp <= now) return error.InvalidCredential;
        return .{ .actor = try allocator.dupe(u8, actor), .host = try allocator.dupe(u8, host), .room = try jamRoom(allocator, config, host, key), .expires_ms = @min(exp, now + 600) * 1000 };
    }
    unreachable;
}

fn credentialMethodUnknown(allocator: std.mem.Allocator, status: std.http.Status, body: []const u8) bool {
    if (status != .not_found) return false;
    const value = std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{}) catch return false;
    return std.mem.eql(u8, string(value, "error") orelse "", "UnknownMethod");
}

fn tokenClaims(allocator: std.mem.Allocator, token: []const u8) !std.json.Value {
    var parts = std.mem.splitScalar(u8, token, '.');
    _ = parts.next() orelse return error.InvalidToken;
    const encoded = parts.next() orelse return error.InvalidToken;
    const bytes = try zat.jwt.base64UrlDecode(allocator, encoded);
    return std.json.parseFromSliceLeaky(std.json.Value, allocator, bytes, .{});
}

pub fn string(value: std.json.Value, key: []const u8) ?[]const u8 {
    const field = if (value == .object) value.object.get(key) orelse return null else return null;
    return if (field == .string) field.string else null;
}

fn tokenType(a: std.mem.Allocator, token: []const u8) ![]const u8 {
    const end = std.mem.findScalar(u8, token, '.') orelse return error.InvalidToken;
    const bytes = try zat.jwt.base64UrlDecode(a, token[0..end]);
    const header = try std.json.parseFromSliceLeaky(std.json.Value, a, bytes, .{});
    return string(header, "typ") orelse return error.InvalidToken;
}

test "a jam room's name says whose it is" {
    const jam = jamOf("at://did:plc:ann/space/fm.plyr.next.jam/k1").?;
    try std.testing.expectEqualStrings("did:plc:ann", jam.host);
    try std.testing.expectEqualStrings("k1", jam.key);
    try std.testing.expectEqual(null, jamOf("queue:did:plc:ann"));
}

test "delegation token type remains distinct from service identity" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expectEqualStrings("JWT", try tokenType(a, "eyJ0eXAiOiJKV1QifQ.e30.signature"));
    try std.testing.expectEqualStrings("atproto-space-delegation+jwt", try tokenType(a, "eyJ0eXAiOiJhdHByb3RvLXNwYWNlLWRlbGVnYXRpb24rand0In0.e30.signature"));
    try std.testing.expectError(error.InvalidToken, tokenType(a, "e30.e30.signature"));
    try std.testing.expectError(error.InvalidToken, tokenType(a, "missing-separators"));
}

test "only an unknown credential method permits a legacy exchange" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expect(credentialMethodUnknown(a, .not_found, "{\"error\":\"UnknownMethod\"}"));
    try std.testing.expect(!credentialMethodUnknown(a, .not_found, "{\"error\":\"SpaceNotFound\"}"));
    try std.testing.expect(!credentialMethodUnknown(a, .forbidden, "{\"error\":\"UnknownMethod\"}"));
    try std.testing.expect(!credentialMethodUnknown(a, .not_found, "not found"));
}

test "the coordinator's did.json is the name its host carries" {
    const config: Config = .{ .audience = "did:web:api.plyr.fm#plyr_jams", .previous_audience = "did:web:jams.next.plyr.fm#jams", .method = "m", .space_type = "t" };
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const doc = (try config.didDocument(arena.allocator(), "jams.next.plyr.fm", "https://jams.next.plyr.fm")).?;
    const parsed = try std.json.parseFromSliceLeaky(std.json.Value, arena.allocator(), doc, .{});
    try std.testing.expectEqualStrings("did:web:jams.next.plyr.fm", parsed.object.get("id").?.string);
    try std.testing.expectEqualStrings("#jams", parsed.object.get("service").?.array.items[0].object.get("id").?.string);
    try std.testing.expect(try config.didDocument(arena.allocator(), "plyr-jams-next.fly.dev", "x") == null);
}
