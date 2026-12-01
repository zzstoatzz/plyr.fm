//! The OAuth session plyr's space consumer mints delegation tokens with.
//!
//! space-stream holds no sessions: a consumer lends it a delegation token
//! from its user's PDS, and the space's authority (through plyr's
//! checkAccess) decides. Only an OAuth session holding a covering `space:`
//! read scope may mint a delegation token (permissioned data proposal,
//! "Delegation token"). App passwords carry no scopes, so a space host
//! refuses them. plyr.fm (SPACE_SYNC_DID) grants plyr's backend client
//! `space:<plyr audio type>?authority=*&action=read` once, by signing in at
//! /oauth/space-sync/start on the api, and the consumer keeps that session
//! refreshed from then on.
//!
//! The backend is the whole OAuth client: it holds the DPoP key and the
//! refresh token, sealed in postgres under a key derived from the client
//! signing key. Rotating OAUTH_CLIENT_SIGNING_KEY already ends every
//! confidential session, so it ends this one too and plyr.fm signs in again.

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");

const log = std.log.scoped(.space_sync_oauth);
const user_agent = "plyr.fm-space-sync/1.0 (+https://plyr.fm)";
const Aead = std.crypto.aead.chacha_poly.XChaCha20Poly1305;
const Hkdf = std.crypto.kdf.hkdf.HkdfSha256;
/// how long a started sign-in may take
const request_ttl_seconds = 10 * 60;

pub const metadata_path = "/oauth/space-sync/client-metadata.json";
pub const start_path = "/oauth/space-sync/start";
pub const callback_path = "/oauth/space-sync/callback";

pub const Config = struct {
    /// the api's public origin, e.g. `https://api.next.plyr.fm`
    origin: []const u8,
    /// the account plyr reads spaces as; plyr's checkAccess admits it
    did: []const u8,
    /// its handle, sent as the sign-in hint
    handle: []const u8,
    /// its PDS, where delegations are minted
    pds: []const u8,
    /// the space type plyr manages
    space_type: []const u8,
    /// the confidential client's authentication key (OAUTH_CLIENT_SIGNING_KEY)
    keypair: zat.Keypair,

    pub fn clientId(self: Config, a: std.mem.Allocator) ![]u8 {
        return std.fmt.allocPrint(a, "{s}{s}", .{ self.origin, metadata_path });
    }

    pub fn redirectUri(self: Config, a: std.mem.Allocator) ![]u8 {
        return std.fmt.allocPrint(a, "{s}{s}", .{ self.origin, callback_path });
    }

    pub fn startUrl(self: Config, a: std.mem.Allocator) ![]u8 {
        return std.fmt.allocPrint(a, "{s}{s}", .{ self.origin, start_path });
    }

    /// read every plyr space under any authority, and nothing else
    pub fn spaceScope(self: Config, a: std.mem.Allocator) ![]u8 {
        return std.fmt.allocPrint(a, "space:{s}?authority=*&action=read", .{self.space_type});
    }

    pub fn scope(self: Config, a: std.mem.Allocator) ![]u8 {
        return std.fmt.allocPrint(a, "atproto space:{s}?authority=*&action=read", .{self.space_type});
    }

    fn sealKey(self: Config) [Aead.key_length]u8 {
        const prk = Hkdf.extract("plyr space sync", &self.keypair.secret_key);
        var key: [Aead.key_length]u8 = undefined;
        Hkdf.expand(&key, "session seal v1", prk);
        return key;
    }
};

/// the client metadata document served at `client_id`
pub fn metadataJson(a: std.mem.Allocator, config: Config) ![]u8 {
    return zat.oauth.clientMetadataJson(a, .{
        .client_id = try config.clientId(a),
        .client_name = "plyr.fm space sync",
        .client_uri = config.origin,
        .redirect_uris = &.{try config.redirectUri(a)},
        .scope = try config.scope(a),
        .keypair = &config.keypair,
    });
}

/// What is sealed for a sign-in in progress (`secret` = PKCE verifier) and
/// for the held session (`secret` = refresh token).
const Sealed = struct {
    issuer: []const u8,
    token_endpoint: []const u8,
    /// hex P-256 secret of the DPoP key
    dpop_key: []const u8,
    secret: []const u8,

    fn dpopKeypair(self: Sealed) !zat.Keypair {
        if (self.dpop_key.len != 64) return error.InvalidSealedSession;
        var secret: [32]u8 = undefined;
        _ = std.fmt.hexToBytes(&secret, self.dpop_key) catch return error.InvalidSealedSession;
        return zat.Keypair.fromSecretKey(.p256, secret);
    }
};

fn hexKey(a: std.mem.Allocator, keypair: zat.Keypair) ![]u8 {
    return std.fmt.allocPrint(a, "{x}", .{&keypair.secret_key});
}

fn seal(a: std.mem.Allocator, io: std.Io, config: Config, value: Sealed) ![]u8 {
    const plain = try std.json.Stringify.valueAlloc(a, value, .{});
    defer {
        std.crypto.secureZero(u8, plain);
        a.free(plain);
    }
    const out = try a.alloc(u8, Aead.nonce_length + plain.len + Aead.tag_length);
    const nonce = out[0..Aead.nonce_length];
    io.random(nonce);
    const tag = out[Aead.nonce_length + plain.len ..][0..Aead.tag_length];
    Aead.encrypt(out[Aead.nonce_length..][0..plain.len], tag, plain, "", nonce.*, config.sealKey());
    return out;
}

/// opens a sealed value; strings point into the returned parse, owned by `a`
fn open(a: std.mem.Allocator, config: Config, sealed: []const u8) !Sealed {
    if (sealed.len < Aead.nonce_length + Aead.tag_length) return error.InvalidSealedSession;
    const nonce = sealed[0..Aead.nonce_length];
    const body = sealed[Aead.nonce_length .. sealed.len - Aead.tag_length];
    const tag = sealed[sealed.len - Aead.tag_length ..][0..Aead.tag_length];
    const plain = try a.alloc(u8, body.len);
    Aead.decrypt(plain, body, tag.*, "", nonce.*, config.sealKey()) catch return error.InvalidSealedSession;
    return std.json.parseFromSliceLeaky(Sealed, a, plain, .{ .allocate = .alloc_always });
}

fn stateDigest(state: []const u8) [32]u8 {
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(state, &digest, .{});
    return digest;
}

/// Begins plyr.fm's sign-in and answers the authorization URL to send the
/// browser to. Anyone may begin; only the sync account can finish.
pub fn begin(a: std.mem.Allocator, io: std.Io, pool: *pg.Pool, config: Config) ![]u8 {
    _ = try pool.exec(delete_expired_requests_sql, .{});
    var transport = zat.HttpTransport.initWithUserAgent(io, a, user_agent);
    defer transport.deinit();
    const issuer = try zat.oauth.discoverAuthorizationServer(a, &transport, config.pds);
    const metadata = try zat.oauth.fetchAuthorizationServerMetadata(a, &transport, issuer);
    const secrets = try zat.oauth.prepareAuthRequestSecrets(a, io);
    const client_id = try config.clientId(a);
    const par = try zat.oauth.sendParRequest(a, io, &transport, .{
        .par_url = metadata.pushed_authorization_request_endpoint,
        .authserver_issuer = metadata.issuer,
        .client_id = client_id,
        .redirect_uri = try config.redirectUri(a),
        .scope = try config.scope(a),
        .state = secrets.state,
        .pkce_challenge = secrets.pkce_challenge,
        .login_hint = config.handle,
        .client_keypair = &config.keypair,
        .dpop_keypair = &secrets.dpop_keypair,
    });
    const sealed = try seal(a, io, config, .{
        .issuer = metadata.issuer,
        .token_endpoint = metadata.token_endpoint,
        .dpop_key = try hexKey(a, secrets.dpop_keypair),
        .secret = secrets.pkce_verifier,
    });
    const digest = stateDigest(secrets.state);
    _ = try pool.exec(insert_request_sql, .{ @as([]const u8, &digest), sealed, @as(i64, request_ttl_seconds) });
    return zat.oauth.authorizationUrl(a, metadata.authorization_endpoint, par.request_uri, client_id, secrets.state);
}

pub const FinishError = error{ UnknownSignIn, IssuerMismatch, WrongAccount, ScopeNotGranted };

/// Finishes the sign-in the authorization server redirected back from, and
/// keeps the session when it is the sync account's and grants the scope.
pub fn finish(a: std.mem.Allocator, io: std.Io, pool: *pg.Pool, config: Config, code: []const u8, state: []const u8, iss: ?[]const u8) !void {
    const digest = stateDigest(state);
    var row = (try pool.row(take_request_sql, .{@as([]const u8, &digest)})) orelse return error.UnknownSignIn;
    const request = open(a, config, try a.dupe(u8, try row.get([]const u8, 0))) catch |err| {
        row.deinit() catch {};
        return err;
    };
    row.deinit() catch {};
    // RFC 9207: the redirect names the server it came from
    if (iss) |value| if (!std.mem.eql(u8, value, request.issuer)) return error.IssuerMismatch;

    var transport = zat.HttpTransport.initWithUserAgent(io, a, user_agent);
    defer transport.deinit();
    const dpop = try request.dpopKeypair();
    const tokens = try zat.oauth.exchangeCodeForToken(a, io, &transport, .{
        .token_url = request.token_endpoint,
        .authserver_issuer = request.issuer,
        .client_id = try config.clientId(a),
        .redirect_uri = try config.redirectUri(a),
        .code = code,
        .pkce_verifier = request.secret,
        .client_keypair = &config.keypair,
        .dpop_keypair = &dpop,
    });
    if (!std.mem.eql(u8, tokens.sub orelse "", config.did)) return error.WrongAccount;
    if (!grants(tokens.scope, try config.spaceScope(a))) return error.ScopeNotGranted;
    const sealed = try seal(a, io, config, .{
        .issuer = request.issuer,
        .token_endpoint = request.token_endpoint,
        .dpop_key = request.dpop_key,
        .secret = tokens.refresh_token,
    });
    _ = try pool.exec(save_session_sql, .{ config.did, tokens.scope, sealed });
    log.info("space sync connected as {s}", .{config.did});
}

/// is `wanted` one of the space-separated scopes in `granted`?
fn grants(granted: []const u8, wanted: []const u8) bool {
    var it = std.mem.tokenizeScalar(u8, granted, ' ');
    while (it.next()) |scope| if (std.mem.eql(u8, scope, wanted)) return true;
    return false;
}

pub const Response = struct { status: std.http.Status, body: []const u8 };

/// The held session, shared by every follower. One call at a time: the
/// refresh token rotates on each use, so two refreshes must never race.
pub const Session = struct {
    io: std.Io,
    allocator: std.mem.Allocator,
    pool: *pg.Pool,
    config: Config,
    mutex: std.Io.Mutex = .init,
    access_token: ?[]u8 = null,
    /// the PDS's latest DPoP nonce
    nonce: ?[]u8 = null,
    dpop: ?zat.Keypair = null,

    /// A DPoP-bound GET on the sync account's PDS, refreshing the session
    /// when it has none yet or the PDS refuses the one it has. `body` is
    /// owned by `a`.
    pub fn get(self: *Session, a: std.mem.Allocator, url: []const u8) !Response {
        try self.mutex.lock(self.io);
        defer self.mutex.unlock(self.io);
        if (self.access_token == null) try self.refresh();
        const first = try self.request(a, url);
        if (first.status != .unauthorized) return first;
        try self.refresh();
        return self.request(a, url);
    }

    fn request(self: *Session, a: std.mem.Allocator, url: []const u8) !Response {
        var transport = zat.HttpTransport.initWithUserAgent(self.io, self.allocator, user_agent);
        defer transport.deinit();
        var result = try zat.oauth.dpopRequest(self.allocator, self.io, &transport, .{
            .url = url,
            .access_token = self.access_token.?,
            .dpop_keypair = &self.dpop.?,
            .dpop_nonce = self.nonce,
        });
        defer result.deinit(self.allocator);
        if (result.dpop_nonce) |nonce| try self.keep(&self.nonce, nonce);
        return .{ .status = result.status, .body = try a.dupe(u8, result.body) };
    }

    /// Spends the stored refresh token for a new access token, storing the
    /// one it rotates to before the access token is used.
    fn refresh(self: *Session) !void {
        var arena = std.heap.ArenaAllocator.init(self.allocator);
        defer arena.deinit();
        const a = arena.allocator();
        const stored = blk: {
            var row = (try self.pool.row(load_session_sql, .{self.config.did})) orelse {
                const start = try self.config.startUrl(a);
                log.err("space sync is not connected: sign in as {s} at {s}", .{ self.config.handle, start });
                return error.SpaceSyncNotConnected;
            };
            defer row.deinit() catch {};
            break :blk try open(a, self.config, try a.dupe(u8, try row.get([]const u8, 0)));
        };
        const dpop = try stored.dpopKeypair();
        var transport = zat.HttpTransport.initWithUserAgent(self.io, a, user_agent);
        defer transport.deinit();
        const tokens = zat.oauth.refreshAccessToken(a, self.io, &transport, .{
            .token_url = stored.token_endpoint,
            .authserver_issuer = stored.issuer,
            .client_id = try self.config.clientId(a),
            .refresh_token = stored.secret,
            .client_keypair = &self.config.keypair,
            .dpop_keypair = &dpop,
        }) catch |err| {
            const start = try self.config.startUrl(a);
            log.err("space sync session refresh failed ({}): sign in as {s} again at {s}", .{ err, self.config.handle, start });
            return err;
        };
        if (!std.mem.eql(u8, tokens.sub orelse self.config.did, self.config.did)) return error.WrongAccount;
        const sealed = try seal(a, self.io, self.config, .{
            .issuer = stored.issuer,
            .token_endpoint = stored.token_endpoint,
            .dpop_key = stored.dpop_key,
            .secret = tokens.refresh_token,
        });
        _ = try self.pool.exec(save_session_sql, .{ self.config.did, tokens.scope, sealed });
        try self.keep(&self.access_token, tokens.access_token);
        self.dpop = dpop;
    }

    fn keep(self: *Session, slot: *?[]u8, value: []const u8) !void {
        const copy = try self.allocator.dupe(u8, value);
        if (slot.*) |old| self.allocator.free(old);
        slot.* = copy;
    }
};

const delete_expired_requests_sql =
    \\DELETE FROM plyr_space.sync_oauth_requests WHERE expires_at < clock_timestamp()
;

const insert_request_sql =
    \\INSERT INTO plyr_space.sync_oauth_requests (state_digest, sealed, expires_at)
    \\VALUES ($1, $2, clock_timestamp() + make_interval(secs => $3))
;

const take_request_sql =
    \\DELETE FROM plyr_space.sync_oauth_requests
    \\WHERE state_digest = $1 AND expires_at >= clock_timestamp()
    \\RETURNING sealed
;

const save_session_sql =
    \\INSERT INTO plyr_space.sync_session (did, scope, sealed)
    \\VALUES ($1, $2, $3)
    \\ON CONFLICT (did) DO UPDATE SET scope = EXCLUDED.scope, sealed = EXCLUDED.sealed, updated_at = clock_timestamp()
;

const load_session_sql =
    \\SELECT sealed FROM plyr_space.sync_session WHERE did = $1
;

fn testConfig() !Config {
    var secret: [32]u8 = undefined;
    @memset(&secret, 7);
    return .{
        .origin = "https://api.example.test",
        .did = "did:plc:sync",
        .handle = "sync.example.test",
        .pds = "https://pds.example.test",
        .space_type = "fm.plyr.next.audio",
        .keypair = try zat.Keypair.fromSecretKey(.p256, secret),
    };
}

test "a sealed session opens only under the key that sealed it" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const config = try testConfig();
    const value: Sealed = .{ .issuer = "https://pds.example.test", .token_endpoint = "https://pds.example.test/oauth/token", .dpop_key = try hexKey(a, config.keypair), .secret = "refresh-me" };
    const sealed = try seal(a, io, config, value);
    try std.testing.expect(std.mem.indexOf(u8, sealed, "refresh-me") == null);
    const opened = try open(a, config, sealed);
    try std.testing.expectEqualStrings("refresh-me", opened.secret);
    try std.testing.expectEqualSlices(u8, &config.keypair.secret_key, &(try opened.dpopKeypair()).secret_key);

    var other = config;
    var other_secret: [32]u8 = undefined;
    @memset(&other_secret, 9);
    other.keypair = try zat.Keypair.fromSecretKey(.p256, other_secret);
    try std.testing.expectError(error.InvalidSealedSession, open(a, other, sealed));
    sealed[sealed.len - 1] ^= 1;
    try std.testing.expectError(error.InvalidSealedSession, open(a, config, sealed));
}

test "the client asks to read plyr spaces under any authority, and nothing more" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const config = try testConfig();
    try std.testing.expectEqualStrings("atproto space:fm.plyr.next.audio?authority=*&action=read", try config.scope(a));
    const metadata = try std.json.parseFromSliceLeaky(std.json.Value, a, try metadataJson(a, config), .{});
    try std.testing.expectEqualStrings("https://api.example.test/oauth/space-sync/client-metadata.json", metadata.object.get("client_id").?.string);
    try std.testing.expectEqualStrings("https://api.example.test/oauth/space-sync/callback", metadata.object.get("redirect_uris").?.array.items[0].string);
    try std.testing.expectEqualStrings("private_key_jwt", metadata.object.get("token_endpoint_auth_method").?.string);
    try std.testing.expect(metadata.object.get("dpop_bound_access_tokens").?.bool);
}

test "a granted scope counts only as a whole word" {
    try std.testing.expect(grants("atproto space:fm.plyr.next.audio?authority=*&action=read", "space:fm.plyr.next.audio?authority=*&action=read"));
    try std.testing.expect(!grants("atproto space:fm.plyr.next.audio?authority=*&action=read_self", "space:fm.plyr.next.audio?authority=*&action=read"));
    try std.testing.expect(!grants("atproto", "space:fm.plyr.next.audio?authority=*&action=read"));
}
