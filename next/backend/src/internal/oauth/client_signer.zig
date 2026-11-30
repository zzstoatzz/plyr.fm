//! Client authentication for the confidential next.plyr.fm OAuth client.
//!
//! The browser is the OAuth client in every way that matters: it generates
//! and keeps the DPoP key, receives and stores the tokens, and writes to the
//! user's PDS itself. The only thing it cannot hold is the client
//! authentication key, so it asks this signer for a short-lived
//! `private_key_jwt` client assertion each time it talks to an authorization
//! server (PAR, code exchange, refresh, revoke). That split is what the
//! atproto OAuth spec calls a browser app coordinating with a
//! "token-mediating backend" to form a confidential client.
//!
//! An assertion only proves "this request comes from plyr's client". It is
//! useless without an authorization code (which the AS only redirects to
//! plyr's registered callback) or a refresh token plus the DPoP key bound to
//! it (which never leaves the browser). The guards here keep the signer from
//! becoming a general oracle anyway: one exact browser origin, a per-client
//! rate limit, a two-minute lifetime with a fresh `jti` on every assertion,
//! and an audience that must be a real atproto authorization server.

const std = @import("std");
const zat = @import("zat");

pub const assertion_type = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

/// Assertions a single client address may request per window. One sign-in is
/// PAR plus the code exchange, each possibly retried once for a DPoP nonce.
pub const rate_limit_per_window: u32 = 20;
pub const rate_window_seconds: i64 = 60;
/// Distinct client addresses tracked before the oldest windows are dropped.
const rate_table_capacity = 8192;
/// How long a verified authorization server stays verified.
pub const issuer_ttl_seconds: i64 = 10 * 60;
const issuer_cache_capacity = 512;

pub const Config = struct {
    /// e.g. `https://next.plyr.fm/oauth-confidential-client-metadata.json`
    client_id: []const u8,
    /// The one browser origin allowed to request assertions.
    origin: []const u8,
    /// P-256 client authentication key.
    keypair: zat.Keypair,

    pub fn parseSecretKey(hex: []const u8) !zat.Keypair {
        const trimmed = std.mem.trim(u8, hex, " \t\r\n");
        if (trimmed.len != 64) return error.InvalidClientSigningKey;
        var secret: [32]u8 = undefined;
        _ = std.fmt.hexToBytes(&secret, trimmed) catch return error.InvalidClientSigningKey;
        return zat.Keypair.fromSecretKey(.p256, secret) catch error.InvalidClientSigningKey;
    }
};

pub const Signer = struct {
    allocator: std.mem.Allocator,
    io: std.Io,
    config: Config,
    jwks: []const u8,
    rate: RateLimiter,
    issuers: IssuerCache,

    pub fn init(allocator: std.mem.Allocator, io: std.Io, config: Config) !Signer {
        return .{
            .allocator = allocator,
            .io = io,
            .config = config,
            .jwks = try zat.oauth.jwksJson(allocator, &config.keypair),
            .rate = .{},
            .issuers = .{},
        };
    }

    pub fn deinit(self: *Signer) void {
        self.allocator.free(self.jwks);
        self.rate.deinit(self.allocator);
        self.issuers.deinit(self.allocator);
    }

    /// Sign one client assertion for `aud`. The caller has already checked the
    /// origin, the rate limit and the issuer.
    pub fn sign(self: *const Signer, allocator: std.mem.Allocator, aud: []const u8) ![]u8 {
        return zat.oauth.createClientAssertion(
            allocator,
            self.io,
            &self.config.keypair,
            self.config.client_id,
            aud,
        );
    }
};

/// Fixed-window counter per client address.
pub const RateLimiter = struct {
    mutex: std.Io.Mutex = .init,
    windows: std.StringHashMapUnmanaged(Window) = .empty,

    const Window = struct { start: i64, count: u32 };

    pub fn deinit(self: *RateLimiter, allocator: std.mem.Allocator) void {
        self.clear(allocator);
        self.windows.deinit(allocator);
    }

    fn clear(self: *RateLimiter, allocator: std.mem.Allocator) void {
        var keys = self.windows.keyIterator();
        while (keys.next()) |key| allocator.free(key.*);
        self.windows.clearRetainingCapacity();
    }

    /// True when `client` may make one more request at `now` (seconds).
    pub fn allow(self: *RateLimiter, allocator: std.mem.Allocator, io: std.Io, client: []const u8, now: i64) bool {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        if (self.windows.getPtr(client)) |window| {
            if (now - window.start >= rate_window_seconds) {
                window.* = .{ .start = now, .count = 1 };
                return true;
            }
            if (window.count >= rate_limit_per_window) return false;
            window.count += 1;
            return true;
        }
        // Every window in a full table is at most one window old or stale;
        // dropping them all is cheaper than tracking age order and only ever
        // forgives, never blocks, a legitimate client.
        if (self.windows.count() >= rate_table_capacity) self.clear(allocator);
        const owned = allocator.dupe(u8, client) catch return false;
        self.windows.put(allocator, owned, .{ .start = now, .count = 1 }) catch {
            allocator.free(owned);
            return false;
        };
        return true;
    }
};

/// Authorization servers whose metadata verified recently.
pub const IssuerCache = struct {
    mutex: std.Io.Mutex = .init,
    expiries: std.StringHashMapUnmanaged(i64) = .empty,

    pub fn deinit(self: *IssuerCache, allocator: std.mem.Allocator) void {
        var keys = self.expiries.keyIterator();
        while (keys.next()) |key| allocator.free(key.*);
        self.expiries.deinit(allocator);
    }

    pub fn fresh(self: *IssuerCache, io: std.Io, issuer: []const u8, now: i64) bool {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        const expiry = self.expiries.get(issuer) orelse return false;
        return now < expiry;
    }

    pub fn remember(self: *IssuerCache, allocator: std.mem.Allocator, io: std.Io, issuer: []const u8, now: i64) void {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        if (self.expiries.getPtr(issuer)) |expiry| {
            expiry.* = now + issuer_ttl_seconds;
            return;
        }
        if (self.expiries.count() >= issuer_cache_capacity) {
            var keys = self.expiries.keyIterator();
            while (keys.next()) |key| allocator.free(key.*);
            self.expiries.clearRetainingCapacity();
        }
        const owned = allocator.dupe(u8, issuer) catch return;
        self.expiries.put(allocator, owned, now + issuer_ttl_seconds) catch allocator.free(owned);
    }
};

/// An audience must be a bare https origin: no path, query, fragment,
/// userinfo or trailing slash. atproto authorization server issuers are
/// origins, and this is what the AS compares `aud` against.
pub fn validAudience(aud: []const u8) bool {
    if (aud.len > 253 + "https://".len + 6) return false;
    if (!std.mem.startsWith(u8, aud, "https://")) return false;
    const authority = aud["https://".len..];
    if (authority.len == 0) return false;
    for (authority) |byte| {
        const ok = std.ascii.isAlphanumeric(byte) or byte == '.' or byte == '-' or byte == ':';
        if (!ok) return false;
    }
    if (authority[0] == '.' or authority[authority.len - 1] == '.') return false;
    if (std.mem.indexOfScalar(u8, authority, ':')) |colon| {
        const port = authority[colon + 1 ..];
        if (colon == 0 or port.len == 0) return false;
        _ = std.fmt.parseInt(u16, port, 10) catch return false;
    }
    return true;
}

test "audiences are bare https origins" {
    try std.testing.expect(validAudience("https://bsky.social"));
    try std.testing.expect(validAudience("https://pds.zat.dev"));
    try std.testing.expect(validAudience("https://localhost:2583"));
    try std.testing.expect(!validAudience("http://bsky.social"));
    try std.testing.expect(!validAudience("https://bsky.social/"));
    try std.testing.expect(!validAudience("https://bsky.social/oauth/token"));
    try std.testing.expect(!validAudience("https://user@bsky.social"));
    try std.testing.expect(!validAudience("https://bsky.social?x=1"));
    try std.testing.expect(!validAudience("https://"));
    try std.testing.expect(!validAudience("https://bsky.social:"));
    try std.testing.expect(!validAudience("https://bsky.social:99999"));
    try std.testing.expect(!validAudience("https://.bsky.social"));
}

test "rate limiter allows a window's budget then refuses until it rolls" {
    var limiter: RateLimiter = .{};
    defer limiter.deinit(std.testing.allocator);
    const io = std.testing.io;
    var index: u32 = 0;
    while (index < rate_limit_per_window) : (index += 1) {
        try std.testing.expect(limiter.allow(std.testing.allocator, io, "203.0.113.7", 1000));
    }
    try std.testing.expect(!limiter.allow(std.testing.allocator, io, "203.0.113.7", 1030));
    try std.testing.expect(limiter.allow(std.testing.allocator, io, "198.51.100.1", 1030));
    try std.testing.expect(limiter.allow(std.testing.allocator, io, "203.0.113.7", 1000 + rate_window_seconds));
}

test "issuer cache forgets after its ttl" {
    var cache: IssuerCache = .{};
    defer cache.deinit(std.testing.allocator);
    const io = std.testing.io;
    try std.testing.expect(!cache.fresh(io, "https://bsky.social", 0));
    cache.remember(std.testing.allocator, io, "https://bsky.social", 0);
    try std.testing.expect(cache.fresh(io, "https://bsky.social", issuer_ttl_seconds - 1));
    try std.testing.expect(!cache.fresh(io, "https://bsky.social", issuer_ttl_seconds));
}

test "assertions carry the client id, audience and the published key id" {
    const keypair = try Config.parseSecretKey("4242424242424242424242424242424242424242424242424242424242424242");
    var signer = try Signer.init(std.testing.allocator, std.testing.io, .{
        .client_id = "https://next.plyr.fm/oauth-confidential-client-metadata.json",
        .origin = "https://next.plyr.fm",
        .keypair = keypair,
    });
    defer signer.deinit();

    const token = try signer.sign(std.testing.allocator, "https://bsky.social");
    defer std.testing.allocator.free(token);
    var parts = std.mem.splitScalar(u8, token, '.');
    const header = try decodeSegment(std.testing.allocator, parts.next().?);
    defer std.testing.allocator.free(header);
    const payload = try decodeSegment(std.testing.allocator, parts.next().?);
    defer std.testing.allocator.free(payload);

    const kid = try keypair.jwkThumbprint(std.testing.allocator);
    defer std.testing.allocator.free(kid);
    try std.testing.expect(std.mem.indexOf(u8, header, kid) != null);
    try std.testing.expect(std.mem.indexOf(u8, header, "\"alg\":\"ES256\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, signer.jwks, kid) != null);
    try std.testing.expect(std.mem.indexOf(u8, payload, "\"aud\":\"https://bsky.social\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, payload, "\"iss\":\"https://next.plyr.fm/oauth-confidential-client-metadata.json\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, payload, "\"sub\":\"https://next.plyr.fm/oauth-confidential-client-metadata.json\"") != null);

    const second = try signer.sign(std.testing.allocator, "https://bsky.social");
    defer std.testing.allocator.free(second);
    try std.testing.expect(!std.mem.eql(u8, token, second));
}

test "signing keys are 32 hex bytes" {
    try std.testing.expectError(error.InvalidClientSigningKey, Config.parseSecretKey("abcd"));
    try std.testing.expectError(error.InvalidClientSigningKey, Config.parseSecretKey("zz11111111111111111111111111111111111111111111111111111111111111"));
    try std.testing.expectError(error.InvalidClientSigningKey, Config.parseSecretKey("0000000000000000000000000000000000000000000000000000000000000000"));
    _ = try Config.parseSecretKey(" 1111111111111111111111111111111111111111111111111111111111111111\n");
}

fn decodeSegment(allocator: std.mem.Allocator, segment: []const u8) ![]u8 {
    const decoder = std.base64.url_safe_no_pad.Decoder;
    const out = try allocator.alloc(u8, try decoder.calcSizeForSlice(segment));
    errdefer allocator.free(out);
    try decoder.decode(out, segment);
    return out;
}
