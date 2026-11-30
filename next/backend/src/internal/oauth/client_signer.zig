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
//! it (which never leaves the browser). The signer has no user session to
//! check, so the origin check only stops other sites' scripts; a non-browser
//! caller can still get assertions. What the confidential client actually
//! rests on is the registered redirect URI and the DPoP binding. The guards
//! here bound the cost of the endpoint: a per-client rate limit (IPv6 by
//! /64), a two-minute lifetime with a fresh `jti` on every assertion, an
//! audience that must be a real atproto authorization server on port 443,
//! a short memory of audiences that failed that check, and a cap on how many
//! request threads may be checking an audience at once.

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
/// How long an audience that failed verification is refused without a refetch.
pub const issuer_failure_ttl_seconds: i64 = 60;
const issuer_cache_capacity = 512;
/// Request threads that may be fetching authorization server metadata at
/// once. A slow or silent audience holds a thread for up to the fetch
/// deadline; this keeps that from reaching the rest of the API.
pub const max_concurrent_verifications: u32 = 4;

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
    verifying: std.atomic.Value(u32) = .init(0),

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

    /// The api's signer, when one is configured. It lives as long as the process.
    pub fn create(allocator: std.mem.Allocator, io: std.Io, config: ?Config) !?*Signer {
        const signer = try allocator.create(Signer);
        signer.* = try init(allocator, io, config orelse {
            allocator.destroy(signer);
            return null;
        });
        return signer;
    }

    pub fn deinit(self: *Signer) void {
        self.allocator.free(self.jwks);
        self.rate.deinit(self.allocator);
        self.issuers.deinit(self.allocator);
    }

    /// Claim one of the verification slots; false when all are busy. Pair a
    /// true result with `endVerification`.
    pub fn beginVerification(self: *Signer) bool {
        const before = self.verifying.fetchAdd(1, .acq_rel);
        if (before < max_concurrent_verifications) return true;
        _ = self.verifying.fetchSub(1, .acq_rel);
        return false;
    }

    pub fn endVerification(self: *Signer) void {
        _ = self.verifying.fetchSub(1, .acq_rel);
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

    fn sweep(self: *RateLimiter, allocator: std.mem.Allocator, now: i64) void {
        var stale: std.ArrayList([]const u8) = .empty;
        defer stale.deinit(allocator);
        var entries = self.windows.iterator();
        while (entries.next()) |entry| {
            if (now - entry.value_ptr.start >= rate_window_seconds) stale.append(allocator, entry.key_ptr.*) catch break;
        }
        for (stale.items) |key| {
            _ = self.windows.remove(key);
            allocator.free(key);
        }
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
        // A full table drops only windows that have rolled over. If every
        // tracked client is still inside its window the table refuses new
        // clients until some roll, so filling it never resets anyone's budget.
        if (self.windows.count() >= rate_table_capacity) {
            self.sweep(allocator, now);
            if (self.windows.count() >= rate_table_capacity) return false;
        }
        const owned = allocator.dupe(u8, client) catch return false;
        self.windows.put(allocator, owned, .{ .start = now, .count = 1 }) catch {
            allocator.free(owned);
            return false;
        };
        return true;
    }
};

/// Recent verdicts on authorization server metadata, good and bad.
pub const IssuerCache = struct {
    mutex: std.Io.Mutex = .init,
    entries: std.StringHashMapUnmanaged(Entry) = .empty,

    const Entry = struct { expiry: i64, verified: bool };
    pub const Verdict = enum { verified, refused, unknown };

    pub fn deinit(self: *IssuerCache, allocator: std.mem.Allocator) void {
        var keys = self.entries.keyIterator();
        while (keys.next()) |key| allocator.free(key.*);
        self.entries.deinit(allocator);
    }

    pub fn lookup(self: *IssuerCache, io: std.Io, issuer: []const u8, now: i64) Verdict {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        const entry = self.entries.get(issuer) orelse return .unknown;
        if (now >= entry.expiry) return .unknown;
        return if (entry.verified) .verified else .refused;
    }

    pub fn remember(self: *IssuerCache, allocator: std.mem.Allocator, io: std.Io, issuer: []const u8, verified: bool, now: i64) void {
        self.mutex.lockUncancelable(io);
        defer self.mutex.unlock(io);
        const entry: Entry = .{
            .expiry = now + if (verified) issuer_ttl_seconds else issuer_failure_ttl_seconds,
            .verified = verified,
        };
        if (self.entries.getPtr(issuer)) |existing| {
            existing.* = entry;
            return;
        }
        if (self.entries.count() >= issuer_cache_capacity) {
            self.sweep(allocator, now);
            // still full of live verdicts: forget, rather than replace, the
            // newcomer; a refusal costs a refetch, a verified AS keeps its slot
            if (self.entries.count() >= issuer_cache_capacity) return;
        }
        const owned = allocator.dupe(u8, issuer) catch return;
        self.entries.put(allocator, owned, entry) catch allocator.free(owned);
    }

    fn sweep(self: *IssuerCache, allocator: std.mem.Allocator, now: i64) void {
        var stale: std.ArrayList([]const u8) = .empty;
        defer stale.deinit(allocator);
        var all = self.entries.iterator();
        while (all.next()) |entry| {
            if (now >= entry.value_ptr.expiry or !entry.value_ptr.verified) stale.append(allocator, entry.key_ptr.*) catch break;
        }
        for (stale.items) |key| {
            _ = self.entries.remove(key);
            allocator.free(key);
        }
    }
};

/// The rate-limit bucket for a client address. IPv6 addresses share a bucket
/// per /64, the smallest block a single host is commonly handed, so rotating
/// addresses inside one allocation buys nothing. IPv4 is keyed as is.
pub fn clientBucket(buffer: *[32]u8, address: []const u8) []const u8 {
    const ip6 = std.Io.net.Ip6Address.parse(address, 0) catch return address;
    const b = ip6.bytes;
    return std.fmt.bufPrint(buffer, "{x:0>2}{x:0>2}:{x:0>2}{x:0>2}:{x:0>2}{x:0>2}:{x:0>2}{x:0>2}::/64", .{
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
    }) catch address;
}

/// An audience must be a bare https origin on the default port: no port,
/// path, query, fragment, userinfo or trailing slash. atproto authorization
/// server issuers are origins, and this is what the AS compares `aud`
/// against. Refusing ports keeps the metadata check from probing arbitrary
/// services.
pub fn validAudience(aud: []const u8) bool {
    if (aud.len > 253 + "https://".len) return false;
    if (!std.mem.startsWith(u8, aud, "https://")) return false;
    const authority = aud["https://".len..];
    if (authority.len == 0) return false;
    for (authority) |byte| {
        const ok = std.ascii.isAlphanumeric(byte) or byte == '.' or byte == '-';
        if (!ok) return false;
    }
    if (authority[0] == '.' or authority[authority.len - 1] == '.') return false;
    return true;
}

test "audiences are bare https origins" {
    try std.testing.expect(validAudience("https://bsky.social"));
    try std.testing.expect(validAudience("https://pds.zat.dev"));
    try std.testing.expect(!validAudience("https://localhost:2583"));
    try std.testing.expect(!validAudience("https://bsky.social:443"));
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

test "a full rate table drops rolled windows and never resets live ones" {
    var limiter: RateLimiter = .{};
    defer limiter.deinit(std.testing.allocator);
    const io = std.testing.io;
    var name_buffer: [16]u8 = undefined;
    var index: usize = 0;
    while (index < rate_table_capacity) : (index += 1) {
        const name = try std.fmt.bufPrint(&name_buffer, "c{d}", .{index});
        try std.testing.expect(limiter.allow(std.testing.allocator, io, name, if (index == 0) 0 else 100));
    }
    var spent: u32 = 1;
    while (spent < rate_limit_per_window) : (spent += 1) _ = limiter.allow(std.testing.allocator, io, "c1", 100);
    // c0's window has rolled by 100; it is the one slot a newcomer can take
    try std.testing.expect(limiter.allow(std.testing.allocator, io, "newcomer", 100));
    try std.testing.expect(!limiter.allow(std.testing.allocator, io, "another", 100));
    try std.testing.expect(!limiter.allow(std.testing.allocator, io, "c1", 100));
}

test "ipv6 clients share a bucket per /64" {
    var a: [32]u8 = undefined;
    var b: [32]u8 = undefined;
    var c: [32]u8 = undefined;
    const first = clientBucket(&a, "2001:db8:1:2::1");
    try std.testing.expectEqualStrings(first, clientBucket(&b, "2001:db8:1:2:ffff:ffff:ffff:ffff"));
    try std.testing.expect(!std.mem.eql(u8, first, clientBucket(&c, "2001:db8:1:3::1")));
    try std.testing.expectEqualStrings("203.0.113.9", clientBucket(&a, "203.0.113.9"));
    try std.testing.expectEqualStrings("unknown", clientBucket(&a, "unknown"));
}

test "verification slots are capped" {
    var signer = try Signer.init(std.testing.allocator, std.testing.io, .{
        .client_id = "https://next.plyr.fm/oauth-confidential-client-metadata.json",
        .origin = "https://next.plyr.fm",
        .keypair = try Config.parseSecretKey("4242424242424242424242424242424242424242424242424242424242424242"),
    });
    defer signer.deinit();
    var held: u32 = 0;
    while (held < max_concurrent_verifications) : (held += 1) try std.testing.expect(signer.beginVerification());
    try std.testing.expect(!signer.beginVerification());
    signer.endVerification();
    try std.testing.expect(signer.beginVerification());
}

test "issuer cache remembers verdicts for their ttl" {
    var cache: IssuerCache = .{};
    defer cache.deinit(std.testing.allocator);
    const io = std.testing.io;
    const gpa = std.testing.allocator;
    try std.testing.expectEqual(IssuerCache.Verdict.unknown, cache.lookup(io, "https://bsky.social", 0));
    cache.remember(gpa, io, "https://bsky.social", true, 0);
    try std.testing.expectEqual(IssuerCache.Verdict.verified, cache.lookup(io, "https://bsky.social", issuer_ttl_seconds - 1));
    try std.testing.expectEqual(IssuerCache.Verdict.unknown, cache.lookup(io, "https://bsky.social", issuer_ttl_seconds));
    cache.remember(gpa, io, "https://silent.example", false, 0);
    try std.testing.expectEqual(IssuerCache.Verdict.refused, cache.lookup(io, "https://silent.example", issuer_failure_ttl_seconds - 1));
    try std.testing.expectEqual(IssuerCache.Verdict.unknown, cache.lookup(io, "https://silent.example", issuer_failure_ttl_seconds));
}

test "a full issuer cache keeps live verified servers" {
    var cache: IssuerCache = .{};
    defer cache.deinit(std.testing.allocator);
    const io = std.testing.io;
    const gpa = std.testing.allocator;
    cache.remember(gpa, io, "https://bsky.social", true, 0);
    var name_buffer: [32]u8 = undefined;
    var index: usize = 0;
    while (index < issuer_cache_capacity * 2) : (index += 1) {
        cache.remember(gpa, io, try std.fmt.bufPrint(&name_buffer, "https://x{d}.example", .{index}), false, 0);
    }
    try std.testing.expectEqual(IssuerCache.Verdict.verified, cache.lookup(io, "https://bsky.social", 1));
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
