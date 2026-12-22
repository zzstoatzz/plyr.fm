//! plyr as the managing app of gated managedspaces: identity, addressing and
//! the service JWT the space's PDS sends with `checkAccess`.
//!
//! An artist's PDS owns the space (`at://{artist}/space/{type}/{skey}`) and
//! names plyr as its managing app. When a reader asks that PDS for a space
//! credential, the PDS asks plyr `checkAccess` with a service JWT the
//! artist's repo key signed. plyr answers one bit; it never holds or relays
//! the bytes. Who passes is decided in access.zig from the artist's policies;
//! the skey is only a name.

const std = @import("std");
const zat = @import("zat");
const service_auth = @import("../atproto/service_auth.zig");
const space_uri = @import("../atproto/space_uri.zig");

pub const check_access_nsid = "com.atproto.managedspace.checkAccess";
/// DID-doc service id of plyr's XRPC appview, next to the managed-space one.
pub const appview_service_id = "plyr_appview";

pub const Config = struct {
    /// e.g. `did:web:api.next.plyr.fm`
    service_did: []const u8,
    /// DID-doc service id without `#`, e.g. `plyr_space`
    service_id: []const u8,
    /// e.g. `https://api.next.plyr.fm`
    service_endpoint: []const u8,
    /// the space type plyr manages, e.g. `fm.plyr.next.audio`
    space_type: []const u8,
    /// where artists publish space policies, e.g. `fm.plyr.policy`
    policy_collection: []const u8 = "fm.plyr.policy",
    /// plyr's space syncer's client_id; an anonymous read attested as this
    /// client may read plyr's audio spaces (see sync_client.zig)
    sync_client_id: ?[]const u8 = null,
    /// where did:plc documents resolve (a local stub in dev/e2e)
    plc_url: []const u8 = "https://plc.directory",
    /// the labeler's `#atproto_label` key (`z…` multibase), when labels are
    /// signed as this DID
    label_key: ?[]const u8 = null,
    /// the name sign-in grants use for plyr's services (`did:web:api.plyr.fm`).
    /// `service_did` stays the managing app, since artists' space policies name it
    public_did: ?[]const u8 = null,
    /// where `{public_did}#plyr_jams` answers (the jams coordinator)
    jams_endpoint: ?[]const u8 = null,

    /// `public_did`'s document, when `host` is the host it names
    pub fn publicDocument(self: Config, allocator: std.mem.Allocator, host: []const u8) !?[]const u8 {
        const did = self.public_did orelse return null;
        if (!std.mem.startsWith(u8, did, "did:web:") or !std.mem.eql(u8, did["did:web:".len..], host)) return null;
        const endpoint = try std.fmt.allocPrint(allocator, "https://{s}", .{host});
        if (self.jams_endpoint) |jams| return try std.json.Stringify.valueAlloc(allocator, .{
            .@"@context" = .{"https://www.w3.org/ns/did/v1"},
            .id = did,
            .service = .{
                .{ .id = "#" ++ appview_service_id, .type = "PlyrAppView", .serviceEndpoint = endpoint },
                .{ .id = "#plyr_jams", .type = "PlyrJamCoordinator", .serviceEndpoint = jams },
            },
        }, .{});
        return try std.json.Stringify.valueAlloc(allocator, .{
            .@"@context" = .{"https://www.w3.org/ns/did/v1"},
            .id = did,
            .service = .{.{ .id = "#" ++ appview_service_id, .type = "PlyrAppView", .serviceEndpoint = endpoint }},
        }, .{});
    }

    /// The managingApp value artists put in their space policy, and the aud
    /// every checkAccess JWT must carry (fragment included).
    pub fn managingApp(self: Config, allocator: std.mem.Allocator) ![]const u8 {
        return std.fmt.allocPrint(allocator, "{s}#{s}", .{ self.service_did, self.service_id });
    }

    pub fn didDocument(self: Config, allocator: std.mem.Allocator) ![]const u8 {
        var out: std.Io.Writer.Allocating = .init(allocator);
        var json: std.json.Stringify = .{ .writer = &out.writer };
        try json.beginObject();
        try json.objectField("@context");
        try json.write(.{ "https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1" });
        try json.objectField("id");
        try json.write(self.service_did);
        if (self.label_key) |key| {
            // what a reader checks queryLabels signatures against
            try json.objectField("verificationMethod");
            try json.write(.{.{
                .id = try std.fmt.allocPrint(allocator, "{s}#atproto_label", .{self.service_did}),
                .type = "Multikey",
                .controller = self.service_did,
                .publicKeyMultibase = key,
            }});
        }
        try json.objectField("service");
        try json.beginArray();
        try json.write(.{
            .id = try std.fmt.allocPrint(allocator, "#{s}", .{self.service_id}),
            .type = "PlyrManagedSpace",
            .serviceEndpoint = self.service_endpoint,
        });
        // the XRPC appview (notifications): what a PDS proxies to for
        // `atproto-proxy: {service_did}#plyr_appview`
        try json.write(.{
            .id = "#" ++ appview_service_id,
            .type = "PlyrAppView",
            .serviceEndpoint = self.service_endpoint,
        });
        if (self.label_key != null) {
            try json.write(.{
                .id = "#atproto_labeler",
                .type = "AtprotoLabeler",
                .serviceEndpoint = self.service_endpoint,
            });
        }
        try json.endArray();
        try json.endObject();
        return out.written();
    }
};

pub const Access = enum {
    read,
    write,

    pub fn parse(text: []const u8) ?Access {
        return std.meta.stringToEnum(Access, text);
    }
};

pub const SpaceUri = space_uri.SpaceUri;
pub const SpaceRecordUri = space_uri.SpaceRecordUri;

pub const AuthError = service_auth.Error;

/// Resolves a DID to its `#atproto` signing key as a multibase string.
pub const KeyLookup = service_auth.KeyLookup;

/// Verify the PDS's service JWT: aud is the managingApp (fragment included),
/// lxm is checkAccess, iss is the space authority, signed by its key.
pub fn verifyServiceAuth(
    allocator: std.mem.Allocator,
    now_seconds: i64,
    token: []const u8,
    managing_app: []const u8,
    authority: []const u8,
    keys: KeyLookup,
) AuthError!void {
    const issuer = try service_auth.verify(allocator, now_seconds, token, .{
        .audiences = &.{managing_app},
        .method = check_access_nsid,
    }, keys);
    defer allocator.free(issuer);
    if (!std.mem.eql(u8, issuer, authority)) return error.BadIssuer;
}

// --- tests -----------------------------------------------------------------

const test_config: Config = .{
    .service_did = "did:web:api.next.plyr.fm",
    .service_id = "plyr_space",
    .service_endpoint = "https://api.next.plyr.fm",
    .space_type = "fm.plyr.next.audio",
};

test "space URIs parse strictly" {
    const space = SpaceUri.parse("at://did:plc:artist/space/fm.plyr.next.audio/supporters").?;
    try std.testing.expectEqualStrings("did:plc:artist", space.authority);
    try std.testing.expectEqualStrings("fm.plyr.next.audio", space.space_type);
    try std.testing.expectEqualStrings("supporters", space.skey);
    try std.testing.expect(SpaceUri.parse("at://did:plc:artist/space/fm.plyr.next.audio") == null);
    try std.testing.expect(SpaceUri.parse("at://did:plc:artist/space/fm.plyr.next.audio/x/y") == null);
    try std.testing.expect(SpaceUri.parse("at://did:plc:artist/fm.plyr.dev.track/abc/x") == null);
    try std.testing.expect(SpaceUri.parse("https://did:plc:artist/space/fm.plyr.next.audio/x") == null);
}

test "space record URIs parse strictly" {
    const record = SpaceRecordUri.parse("at://did:plc:artist/space/fm.plyr.next.audio/supporters/did:plc:artist/fm.plyr.dev.track/3l2abc").?;
    try std.testing.expectEqualStrings("at://did:plc:artist/space/fm.plyr.next.audio/supporters", record.space_uri);
    try std.testing.expectEqualStrings("supporters", record.space.skey);
    try std.testing.expectEqualStrings("did:plc:artist", record.repo);
    try std.testing.expectEqualStrings("fm.plyr.dev.track", record.collection);
    try std.testing.expectEqualStrings("3l2abc", record.rkey);
    try std.testing.expect(SpaceRecordUri.parse("at://did:plc:artist/space/fm.plyr.next.audio/supporters") == null);
    try std.testing.expect(SpaceRecordUri.parse("at://did:plc:artist/space/fm.plyr.next.audio/supporters/did:plc:artist/fm.plyr.dev.track") == null);
    try std.testing.expect(SpaceRecordUri.parse("at://did:plc:artist/fm.plyr.dev.track/3l2abc") == null);
    try std.testing.expect(SpaceRecordUri.parse("at://did:plc:a/space/fm.plyr.next.audio/s/did:plc:a/fm.plyr.dev.track/x/y") == null);
}

test "did document names the managing-app service" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    try std.testing.expectEqualStrings("did:web:api.next.plyr.fm#plyr_space", try test_config.managingApp(arena));
    const doc = try zat.DidDocument.parse(arena, try test_config.didDocument(arena));
    try std.testing.expectEqualStrings("did:web:api.next.plyr.fm", doc.id);
    try std.testing.expectEqualStrings("#plyr_space", doc.services[0].id);
    try std.testing.expectEqualStrings("https://api.next.plyr.fm", doc.services[0].service_endpoint);
    try std.testing.expectEqualStrings("#plyr_appview", doc.services[1].id);
    try std.testing.expectEqualStrings("https://api.next.plyr.fm", doc.services[1].service_endpoint);
    try std.testing.expectEqual(@as(usize, 2), doc.services.len);

    var labeling = test_config;
    labeling.label_key = "zQ3shtest";
    const labeled = try zat.DidDocument.parse(arena, try labeling.didDocument(arena));
    try std.testing.expectEqualStrings("#atproto_labeler", labeled.services[2].id);
    try std.testing.expectEqualStrings("zQ3shtest", labeled.labelerKey().?.public_key_multibase);
    try std.testing.expectEqualStrings("https://api.next.plyr.fm", labeled.labelerEndpoint().?);
    try std.testing.expect(doc.labelerKey() == null);
}

const TestKeys = struct {
    did: []const u8,
    multibase: []const u8,

    fn lookup(context: *anyopaque, allocator: std.mem.Allocator, did: []const u8) anyerror![]const u8 {
        const self: *TestKeys = @ptrCast(@alignCast(context));
        if (!std.mem.eql(u8, did, self.did)) return error.UnknownDid;
        return allocator.dupe(u8, self.multibase);
    }
};

fn signToken(arena: std.mem.Allocator, keypair: zat.Keypair, claims: anytype) ![]const u8 {
    var payload: std.Io.Writer.Allocating = .init(arena);
    try std.json.Stringify.value(claims, .{ .emit_null_optional_fields = false }, &payload.writer);
    const header = try zat.jwt.base64UrlEncode(arena, "{\"alg\":\"ES256K\",\"typ\":\"JWT\"}");
    const body = try zat.jwt.base64UrlEncode(arena, payload.written());
    const signed_input = try std.fmt.allocPrint(arena, "{s}.{s}", .{ header, body });
    const signature = try keypair.sign(signed_input);
    const encoded = try zat.jwt.base64UrlEncode(arena, &signature.bytes);
    return std.fmt.allocPrint(arena, "{s}.{s}", .{ signed_input, encoded });
}

test "service JWTs are bound to the managing app, method, authority and key" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    const keypair = try zat.Keypair.fromSecretKey(.secp256k1, @splat(7));
    const other = try zat.Keypair.fromSecretKey(.secp256k1, @splat(9));
    const public_key = try keypair.publicKey();
    const encoded_key = try zat.multicodec.encodePublicKey(arena, .secp256k1, &public_key);
    var keys: TestKeys = .{
        .did = "did:plc:artist",
        .multibase = try zat.multibase.encode(arena, .base58btc, encoded_key),
    };
    const lookup: KeyLookup = .{ .context = &keys, .lookup_fn = TestKeys.lookup };
    const app = try test_config.managingApp(arena);
    const now: i64 = 1_800_000_000;

    const good = try signToken(arena, keypair, .{
        .iss = "did:plc:artist",
        .aud = app,
        .exp = now + 60,
        .lxm = check_access_nsid,
    });
    try verifyServiceAuth(arena, now, good, app, "did:plc:artist", lookup);

    // the bare DID is not the audience: the fragment is part of it
    const bare = try signToken(arena, keypair, .{ .iss = "did:plc:artist", .aud = "did:web:api.next.plyr.fm", .exp = now + 60, .lxm = check_access_nsid });
    try std.testing.expectError(error.BadAudience, verifyServiceAuth(arena, now, bare, app, "did:plc:artist", lookup));

    const wrong_method = try signToken(arena, keypair, .{ .iss = "did:plc:artist", .aud = app, .exp = now + 60, .lxm = "com.atproto.repo.getRecord" });
    try std.testing.expectError(error.BadMethod, verifyServiceAuth(arena, now, wrong_method, app, "did:plc:artist", lookup));

    try std.testing.expectError(error.BadIssuer, verifyServiceAuth(arena, now, good, app, "did:plc:someone", lookup));
    try std.testing.expectError(error.Expired, verifyServiceAuth(arena, now + 600, good, app, "did:plc:artist", lookup));

    const long_lived = try signToken(arena, keypair, .{ .iss = "did:plc:artist", .aud = app, .exp = now + 86_400, .lxm = check_access_nsid });
    try std.testing.expectError(error.Expired, verifyServiceAuth(arena, now, long_lived, app, "did:plc:artist", lookup));

    const forged = try signToken(arena, other, .{ .iss = "did:plc:artist", .aud = app, .exp = now + 60, .lxm = check_access_nsid });
    try std.testing.expectError(error.BadSignature, verifyServiceAuth(arena, now, forged, app, "did:plc:artist", lookup));

    const fragment_issuer = try signToken(arena, keypair, .{ .iss = "did:plc:artist#atproto_pds", .aud = app, .exp = now + 60, .lxm = check_access_nsid });
    try verifyServiceAuth(arena, now, fragment_issuer, app, "did:plc:artist", lookup);
}

test "the public name answers only on its own host" {
    const config: Config = .{
        .service_did = "did:web:api.next.plyr.fm",
        .service_id = "plyr_space",
        .service_endpoint = "https://api.next.plyr.fm",
        .space_type = "fm.plyr.next.audio",
        .public_did = "did:web:api.plyr.fm",
        .jams_endpoint = "https://jams.plyr.fm",
    };
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expect(try config.publicDocument(arena.allocator(), "api.next.plyr.fm") == null);
    const doc = (try config.publicDocument(arena.allocator(), "api.plyr.fm")).?;
    const parsed = try std.json.parseFromSliceLeaky(std.json.Value, arena.allocator(), doc, .{});
    try std.testing.expectEqualStrings("did:web:api.plyr.fm", parsed.object.get("id").?.string);
    const services = parsed.object.get("service").?.array.items;
    try std.testing.expectEqualStrings("#plyr_appview", services[0].object.get("id").?.string);
    try std.testing.expectEqualStrings("https://api.plyr.fm", services[0].object.get("serviceEndpoint").?.string);
    try std.testing.expectEqualStrings("#plyr_jams", services[1].object.get("id").?.string);
}
