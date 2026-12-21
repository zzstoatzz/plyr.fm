//! plyr's space syncer, as an app. It reads the spaces plyr manages as
//! itself, never as a user.
//!
//! For a managedspace, `authorizeSpaceSync` needs no delegation token: the
//! space's PDS verifies the syncer's client attestation, then asks the
//! managing app (plyr's `checkAccess`, with no `repo` and the attested
//! `clientId`) whether that app may read. plyr answers yes only for this
//! client's id (see api/managed_space.zig). So the syncer needs nothing but
//! its own client authentication key: no account, session or sign-in.
//!
//! The attestation is a `private_key_jwt`-shaped token (`typ`
//! `atproto-client-attestation+jwt`, `iss` = `sub` = client_id, `aud` =
//! `<authority did>#atproto_pds`, single use, 60 seconds) signed with a key
//! the client metadata publishes (permissioned data proposal, "Client
//! attestation"; `buildClientAttestation` in `@atproto/space`).

const std = @import("std");
const zat = @import("zat");

pub const metadata_path = "/oauth/space-sync/client-metadata.json";
pub const attestation_typ = "atproto-client-attestation+jwt";
/// what `@atproto/space` gives an attestation
const attestation_ttl_seconds = 60;

pub const Config = struct {
    /// the api's public origin, e.g. `https://api.next.plyr.fm`
    origin: []const u8,
    /// the client authentication key (OAUTH_CLIENT_SIGNING_KEY)
    keypair: zat.Keypair,

    pub fn clientId(self: Config, a: std.mem.Allocator) ![]u8 {
        return std.fmt.allocPrint(a, "{s}{s}", .{ self.origin, metadata_path });
    }
};

/// The client metadata document served at `client_id`: what a space host
/// fetches to find the key an attestation is signed with. The syncer never
/// runs an authorization flow; the metadata schema still requires a
/// redirect URI, so it names the api's origin.
pub fn metadataJson(a: std.mem.Allocator, config: Config) ![]u8 {
    return zat.oauth.clientMetadataJson(a, .{
        .client_id = try config.clientId(a),
        .client_name = "plyr.fm space sync",
        .client_uri = config.origin,
        .redirect_uris = &.{try std.fmt.allocPrint(a, "{s}/", .{config.origin})},
        .scope = "atproto",
        .keypair = &config.keypair,
    });
}

/// A fresh attestation addressed to the PDS of `authority`, the space's
/// owner. Each one is good for one `authorizeSpaceSync`.
pub fn attestation(a: std.mem.Allocator, io: std.Io, config: Config, authority: []const u8) ![]u8 {
    var jti_bytes: [16]u8 = undefined;
    io.random(&jti_bytes);
    const now = std.Io.Timestamp.now(io, .real).toSeconds();
    const header = try std.fmt.allocPrint(a, "{{\"typ\":\"{s}\",\"alg\":\"{s}\",\"kid\":{f}}}", .{
        attestation_typ,
        @tagName(config.keypair.algorithm()),
        std.json.fmt(try config.keypair.jwkThumbprint(a), .{}),
    });
    const client_id = try config.clientId(a);
    const payload = try std.fmt.allocPrint(a, "{{\"iss\":{f},\"sub\":{f},\"aud\":{f},\"jti\":\"{x}\",\"iat\":{d},\"exp\":{d}}}", .{
        std.json.fmt(client_id, .{}),
        std.json.fmt(client_id, .{}),
        std.json.fmt(try std.fmt.allocPrint(a, "{s}#atproto_pds", .{authority}), .{}),
        &jti_bytes,
        now,
        now + attestation_ttl_seconds,
    });
    return zat.oauth.createJwt(a, header, payload, &config.keypair);
}

fn testConfig() !Config {
    var secret: [32]u8 = undefined;
    @memset(&secret, 7);
    return .{ .origin = "https://api.example.test", .keypair = try zat.Keypair.fromSecretKey(.p256, secret) };
}

fn decodePart(a: std.mem.Allocator, part: []const u8) !std.json.Value {
    const decoder = std.base64.url_safe_no_pad.Decoder;
    const out = try a.alloc(u8, try decoder.calcSizeForSlice(part));
    try decoder.decode(out, part);
    return std.json.parseFromSliceLeaky(std.json.Value, a, out, .{});
}

test "an attestation names the client and the authority's PDS, and lives a minute" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const config = try testConfig();
    const token = try attestation(a, threaded.io(), config, "did:plc:artist");
    var parts = std.mem.splitScalar(u8, token, '.');
    const header = try decodePart(a, parts.next().?);
    const payload = try decodePart(a, parts.next().?);
    try std.testing.expectEqualStrings(attestation_typ, header.object.get("typ").?.string);
    try std.testing.expectEqualStrings("ES256", header.object.get("alg").?.string);
    try std.testing.expectEqualStrings(try config.keypair.jwkThumbprint(a), header.object.get("kid").?.string);
    const client_id = "https://api.example.test/oauth/space-sync/client-metadata.json";
    try std.testing.expectEqualStrings(client_id, payload.object.get("iss").?.string);
    try std.testing.expectEqualStrings(client_id, payload.object.get("sub").?.string);
    try std.testing.expectEqualStrings("did:plc:artist#atproto_pds", payload.object.get("aud").?.string);
    try std.testing.expectEqual(@as(usize, 32), payload.object.get("jti").?.string.len);
    try std.testing.expectEqual(@as(i64, 60), payload.object.get("exp").?.integer - payload.object.get("iat").?.integer);
    // two attestations never share a jti: each is single use
    const again = try attestation(a, threaded.io(), config, "did:plc:artist");
    try std.testing.expect(!std.mem.eql(u8, token, again));
}

test "the metadata publishes the key attestations are checked against" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const config = try testConfig();
    const metadata = try std.json.parseFromSliceLeaky(std.json.Value, a, try metadataJson(a, config), .{});
    try std.testing.expectEqualStrings("https://api.example.test/oauth/space-sync/client-metadata.json", metadata.object.get("client_id").?.string);
    try std.testing.expectEqualStrings("private_key_jwt", metadata.object.get("token_endpoint_auth_method").?.string);
    const key = metadata.object.get("jwks").?.object.get("keys").?.array.items[0];
    try std.testing.expectEqualStrings(try config.keypair.jwkThumbprint(a), key.object.get("kid").?.string);
}
