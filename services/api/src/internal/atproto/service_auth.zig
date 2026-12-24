//! Inter-service auth: the short-lived JWT an account's PDS signs with the
//! account's repo key (`com.atproto.server.getServiceAuth`, or minted by the
//! PDS itself when it proxies a request).
//!
//! The verifier binds a token to one audience set and one XRPC method, bounds
//! its lifetime, and checks the signature against the issuer's current
//! `#atproto` key. It returns the issuer DID; what that account may do is the
//! caller's decision.

const std = @import("std");
const zat = @import("zat");
const signing_keys = @import("signing_keys.zig");
pub const SigningKeys = signing_keys.SigningKeys;
const service_auth = @This();

/// Clock skew tolerated on expiry, in seconds.
pub const expiry_skew_seconds = 30;
/// Longest lifetime accepted (service auth is short-lived; a far-future exp
/// is a replayable credential).
pub const max_lifetime_seconds = 5 * 60;

pub const Error = error{
    OutOfMemory,
    MalformedToken,
    BadAudience,
    BadMethod,
    BadIssuer,
    Expired,
    IssuerKeyUnavailable,
    BadSignature,
};

/// Resolves a DID to its `#atproto` signing key as a multibase string.
pub const KeyLookup = struct {
    context: *anyopaque,
    lookup_fn: *const fn (*anyopaque, std.mem.Allocator, []const u8) anyerror![]const u8,

    pub fn lookup(self: KeyLookup, allocator: std.mem.Allocator, did: []const u8) ![]const u8 {
        return self.lookup_fn(self.context, allocator, did);
    }
};

pub const Expectation = struct {
    /// Every audience this service answers to. A PDS may put the bare service
    /// DID or the DID with a service fragment in `aud`.
    audiences: []const []const u8,
    /// The XRPC method the token must name in `lxm`.
    method: []const u8,
};

/// Verify `token` and return its issuer DID (any `#fragment` removed), owned
/// by `allocator`.
pub fn verify(
    allocator: std.mem.Allocator,
    now_seconds: i64,
    token: []const u8,
    expectation: Expectation,
    keys: KeyLookup,
) Error![]const u8 {
    var jwt = zat.Jwt.parse(allocator, token) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => return error.MalformedToken,
    };
    defer jwt.deinit();
    const payload = jwt.payload;
    if (!oneOf(payload.aud, expectation.audiences)) return error.BadAudience;
    const lxm = payload.lxm orelse return error.BadMethod;
    if (!std.mem.eql(u8, lxm, expectation.method)) return error.BadMethod;
    const issuer = if (std.mem.findScalar(u8, payload.iss, '#')) |hash| payload.iss[0..hash] else payload.iss;
    if (zat.Did.parse(issuer) == null) return error.BadIssuer;
    if (now_seconds > payload.exp + expiry_skew_seconds) return error.Expired;
    if (payload.exp - now_seconds > max_lifetime_seconds + expiry_skew_seconds) return error.Expired;
    const key = keys.lookup(allocator, issuer) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => return error.IssuerKeyUnavailable,
    };
    defer allocator.free(key);
    jwt.verify(key) catch return error.BadSignature;
    return allocator.dupe(u8, issuer);
}

/// Where a service that resolves issuers itself (no injected key source)
/// finds them: the coordinator's endpoints, uploads and downloads.
pub const Resolved = struct {
    audience: []const u8,
    /// the name this service went by before `audience`; sessions granted under
    /// it keep minting tokens for it until they sign in again
    previous_audience: ?[]const u8 = null,
    method: []const u8,
    plc_url: []const u8 = "https://plc.directory",
    /// null reads the issuer's document for every token
    keys: ?*SigningKeys = null,
};

/// A verified issuer and the `#atproto` key that signed its token, both owned
/// by the caller's allocator. The key lets a caller check further tokens the
/// same account signed (a space delegation).
pub const Identity = struct { issuer: []const u8, public_key: []const u8 };

pub const ResolvedError = error{ OutOfMemory, InvalidIdentity, IdentityUnavailable };

/// `verify` against the issuer's own DID document. The token must also
/// declare `typ: JWT`, so a space delegation token (same key, other type) is
/// never accepted as service auth. A document that cannot be fetched is
/// `IdentityUnavailable`; every other failure is `InvalidIdentity`.
pub fn verifyResolved(allocator: std.mem.Allocator, io: std.Io, token: []const u8, config: Resolved) ResolvedError!Identity {
    if (!declaresJwt(allocator, token)) return error.InvalidIdentity;
    var unkept: ?SigningKeys = if (config.keys == null) .init(allocator, io, config.plc_url) else null;
    defer if (unkept) |*keys| keys.deinit();
    const now = std.Io.Timestamp.now(io, .real).toSeconds();
    const both = [_][]const u8{ config.audience, config.previous_audience orelse config.audience };
    var account: Account = .{ .keys = config.keys orelse &unkept.?, .now = now };
    const issuer = account.verify(allocator, token, .{ .audiences = &both, .method = config.method }) catch |err| return switch (err) {
        error.OutOfMemory => error.OutOfMemory,
        error.IssuerKeyUnavailable => if (account.unavailable) error.IdentityUnavailable else error.InvalidIdentity,
        else => error.InvalidIdentity,
    };
    const key = account.key orelse return error.InvalidIdentity;
    return .{ .issuer = issuer, .public_key = try allocator.dupe(u8, key.multibase()) };
}

/// `verify` with keys kept between requests.
pub fn verifyWith(allocator: std.mem.Allocator, now: i64, token: []const u8, expectation: Expectation, keys: *SigningKeys) Error![]const u8 {
    var account: Account = .{ .keys = keys, .now = now };
    return account.verify(allocator, token, expectation);
}

/// One token's issuer and the key found for it.
const Account = struct {
    keys: *SigningKeys,
    now: i64,
    key: ?signing_keys.Key = null,
    reread: bool = false,
    unavailable: bool = false,

    fn verify(self: *Account, allocator: std.mem.Allocator, token: []const u8, expectation: Expectation) Error![]const u8 {
        const lookup: KeyLookup = .{ .context = self, .lookup_fn = find };
        return service_auth.verify(allocator, self.now, token, expectation, lookup) catch |err| switch (err) {
            // the account may have a new key since this one was read
            error.BadSignature => {
                if (self.now - self.key.?.read_at < signing_keys.settled_s) return err;
                self.reread = true;
                return service_auth.verify(allocator, self.now, token, expectation, lookup);
            },
            else => return err,
        };
    }

    fn find(context: *anyopaque, allocator: std.mem.Allocator, did: []const u8) anyerror![]const u8 {
        const self: *Account = @ptrCast(@alignCast(context));
        if (self.reread) self.keys.forget(did);
        const found = if (self.reread) self.keys.read(did, self.now) else self.keys.find(did, self.now);
        self.key = found catch |err| {
            self.unavailable = switch (err) {
                error.IdentityUnavailable => true,
                error.InvalidIdentity, error.OutOfMemory => false,
            };
            return err;
        };
        return allocator.dupe(u8, self.key.?.multibase());
    }
};

fn declaresJwt(allocator: std.mem.Allocator, token: []const u8) bool {
    const end = std.mem.findScalar(u8, token, '.') orelse return false;
    const bytes = zat.jwt.base64UrlDecode(allocator, token[0..end]) catch return false;
    defer allocator.free(bytes);
    const header = std.json.parseFromSlice(std.json.Value, allocator, bytes, .{}) catch return false;
    defer header.deinit();
    if (header.value != .object) return false;
    const typ = header.value.object.get("typ") orelse return false;
    return typ == .string and std.mem.eql(u8, typ.string, "JWT");
}

fn oneOf(value: []const u8, candidates: []const []const u8) bool {
    for (candidates) |candidate| if (std.mem.eql(u8, value, candidate)) return true;
    return false;
}

// --- tests -----------------------------------------------------------------

pub const TestKeys = struct {
    did: []const u8,
    multibase: []const u8,

    pub fn keys(self: *TestKeys) KeyLookup {
        return .{ .context = self, .lookup_fn = lookup };
    }

    fn lookup(context: *anyopaque, allocator: std.mem.Allocator, did: []const u8) anyerror![]const u8 {
        const self: *TestKeys = @ptrCast(@alignCast(context));
        if (!std.mem.eql(u8, did, self.did)) return error.UnknownDid;
        return allocator.dupe(u8, self.multibase);
    }
};

/// Test helper: a multibase public key for `keypair`.
pub fn testMultibase(arena: std.mem.Allocator, keypair: zat.Keypair) ![]const u8 {
    const public_key = try keypair.publicKey();
    const encoded_key = try zat.multicodec.encodePublicKey(arena, .secp256k1, &public_key);
    return zat.multibase.encode(arena, .base58btc, encoded_key);
}

/// Test helper: an ES256K service JWT over `claims`.
pub fn signTestToken(arena: std.mem.Allocator, keypair: zat.Keypair, claims: anytype) ![]const u8 {
    var payload: std.Io.Writer.Allocating = .init(arena);
    try std.json.Stringify.value(claims, .{ .emit_null_optional_fields = false }, &payload.writer);
    const header = try zat.jwt.base64UrlEncode(arena, "{\"alg\":\"ES256K\",\"typ\":\"JWT\"}");
    const body = try zat.jwt.base64UrlEncode(arena, payload.written());
    const signed_input = try arena.print("{s}.{s}", .{ header, body });
    const signature = try keypair.sign(signed_input);
    const encoded = try zat.jwt.base64UrlEncode(arena, &signature.bytes);
    return arena.print("{s}.{s}", .{ signed_input, encoded });
}

test "service JWTs bind audience, method, lifetime and the issuer's key" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    const keypair = try zat.Keypair.fromSecretKey(.secp256k1, @splat(7));
    const other = try zat.Keypair.fromSecretKey(.secp256k1, @splat(9));
    var keys: TestKeys = .{ .did = "did:plc:listener", .multibase = try testMultibase(arena, keypair) };
    const expectation: Expectation = .{
        .audiences = &.{ "did:web:api.example", "did:web:api.example#plyr_appview" },
        .method = "fm.plyr.notification.listNotifications",
    };
    const now: i64 = 1_800_000_000;

    const bare = try signTestToken(arena, keypair, .{ .iss = "did:plc:listener", .aud = "did:web:api.example", .exp = now + 60, .lxm = expectation.method });
    try std.testing.expectEqualStrings("did:plc:listener", try verify(arena, now, bare, expectation, keys.keys()));

    const fragment = try signTestToken(arena, keypair, .{ .iss = "did:plc:listener#atproto", .aud = "did:web:api.example#plyr_appview", .exp = now + 60, .lxm = expectation.method });
    try std.testing.expectEqualStrings("did:plc:listener", try verify(arena, now, fragment, expectation, keys.keys()));

    const foreign = try signTestToken(arena, keypair, .{ .iss = "did:plc:listener", .aud = "did:web:elsewhere.example", .exp = now + 60, .lxm = expectation.method });
    try std.testing.expectError(error.BadAudience, verify(arena, now, foreign, expectation, keys.keys()));

    const other_method = try signTestToken(arena, keypair, .{ .iss = "did:plc:listener", .aud = "did:web:api.example", .exp = now + 60, .lxm = "fm.plyr.notification.updateSeen" });
    try std.testing.expectError(error.BadMethod, verify(arena, now, other_method, expectation, keys.keys()));

    const no_method = try signTestToken(arena, keypair, .{ .iss = "did:plc:listener", .aud = "did:web:api.example", .exp = now + 60 });
    try std.testing.expectError(error.BadMethod, verify(arena, now, no_method, expectation, keys.keys()));

    const not_a_did = try signTestToken(arena, keypair, .{ .iss = "listener.example", .aud = "did:web:api.example", .exp = now + 60, .lxm = expectation.method });
    try std.testing.expectError(error.BadIssuer, verify(arena, now, not_a_did, expectation, keys.keys()));

    try std.testing.expectError(error.Expired, verify(arena, now + 600, bare, expectation, keys.keys()));
    const long_lived = try signTestToken(arena, keypair, .{ .iss = "did:plc:listener", .aud = "did:web:api.example", .exp = now + 86_400, .lxm = expectation.method });
    try std.testing.expectError(error.Expired, verify(arena, now, long_lived, expectation, keys.keys()));

    const unknown = try signTestToken(arena, keypair, .{ .iss = "did:plc:stranger", .aud = "did:web:api.example", .exp = now + 60, .lxm = expectation.method });
    try std.testing.expectError(error.IssuerKeyUnavailable, verify(arena, now, unknown, expectation, keys.keys()));

    const forged = try signTestToken(arena, other, .{ .iss = "did:plc:listener", .aud = "did:web:api.example", .exp = now + 60, .lxm = expectation.method });
    try std.testing.expectError(error.BadSignature, verify(arena, now, forged, expectation, keys.keys()));

    try std.testing.expectError(error.MalformedToken, verify(arena, now, "not.a.jwt", expectation, keys.keys()));
}

test "a DID document naming another DID is an invalid identity, not an unavailable one" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();

    const Directory = struct {
        fn serve(listener: *std.Io.net.Server, server_io: std.Io) !void {
            const replies = [_]struct { status: []const u8, body: []const u8 }{
                .{ .status = "200 OK", .body = "{\"id\":\"did:plc:zzzzzzzzzzzzzzzzzzzzzzzz\"}" },
                .{ .status = "500 Internal Server Error", .body = "" },
            };
            for (replies) |reply| {
                const stream = try listener.accept(server_io);
                defer stream.close(server_io);
                var read_buffer: [4096]u8 = undefined;
                var reader = stream.reader(server_io, &read_buffer);
                while (true) {
                    const line = try reader.interface.takeDelimiterInclusive('\n');
                    if (std.mem.eql(u8, line, "\r\n")) break;
                }
                var write_buffer: [512]u8 = undefined;
                var writer = stream.writer(server_io, &write_buffer);
                try writer.interface.print("HTTP/1.1 {s}\r\nContent-Length: {d}\r\nConnection: close\r\n\r\n{s}", .{ reply.status, reply.body.len, reply.body });
                try writer.interface.flush();
            }
        }
    };
    var address = try std.Io.net.IpAddress.parse("127.0.0.1", 0);
    var listener = try address.listen(io, .{ .reuse_address = true });
    defer listener.deinit(io);
    var serving = try io.concurrent(Directory.serve, .{ &listener, io });
    defer serving.cancel(io) catch {};

    const keypair = try zat.Keypair.fromSecretKey(.secp256k1, @splat(7));
    const config: Resolved = .{
        .audience = "did:web:api.example",
        .method = "fm.plyr.upload",
        .plc_url = try arena.print("http://127.0.0.1:{d}", .{listener.socket.address.getPort()}),
    };
    const token = try signTestToken(arena, keypair, .{
        .iss = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
        .aud = config.audience,
        .exp = std.Io.Timestamp.now(io, .real).toSeconds() + 60,
        .lxm = config.method,
    });
    try std.testing.expectError(error.InvalidIdentity, verifyResolved(arena, io, token, config));
    try std.testing.expectError(error.IdentityUnavailable, verifyResolved(arena, io, token, config));
}

test "resolved service auth only accepts tokens typed as JWT" {
    try std.testing.expect(declaresJwt(std.testing.allocator, "eyJ0eXAiOiJKV1QifQ.e30.signature"));
    try std.testing.expect(!declaresJwt(std.testing.allocator, "eyJ0eXAiOiJhdHByb3RvLXNwYWNlLWRlbGVnYXRpb24rand0In0.e30.signature"));
    try std.testing.expect(!declaresJwt(std.testing.allocator, "e30.e30.signature"));
    try std.testing.expect(!declaresJwt(std.testing.allocator, "missing-separators"));
}

/// A PLC directory with one account, whose key and availability change.
const TestDirectory = struct {
    const did = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

    io: std.Io,
    listener: std.Io.net.Server,
    mutex: std.Io.Mutex = .init,
    key: ?[]const u8,
    reads: usize = 0,

    fn serve(self: *TestDirectory) void {
        while (true) self.answer() catch return;
    }

    fn answer(self: *TestDirectory) !void {
        const stream = try self.listener.accept(self.io);
        defer stream.close(self.io);
        var read_buffer: [4096]u8 = undefined;
        var reader = stream.reader(self.io, &read_buffer);
        while (true) {
            const line = try reader.interface.takeDelimiterInclusive('\n');
            if (std.mem.eql(u8, line, "\r\n")) break;
        }
        var body_buffer: [1024]u8 = undefined;
        const body: ?[]const u8 = blk: {
            try self.mutex.lock(self.io);
            defer self.mutex.unlock(self.io);
            self.reads += 1;
            const key = self.key orelse break :blk null;
            break :blk try std.mem.print(&body_buffer, "{{\"id\":\"{s}\",\"verificationMethod\":[{{\"id\":\"{s}#atproto\",\"type\":\"Multikey\",\"controller\":\"{s}\",\"publicKeyMultibase\":\"{s}\"}}]}}", .{ did, did, did, key });
        };
        var write_buffer: [512]u8 = undefined;
        var writer = stream.writer(self.io, &write_buffer);
        const text: []const u8 = body orelse "";
        const status = if (body == null) "500 Internal Server Error" else "200 OK";
        try writer.interface.print("HTTP/1.1 {s}\r\nContent-Length: {d}\r\nConnection: close\r\n\r\n{s}", .{ status, text.len, text });
        try writer.interface.flush();
    }

    fn become(self: *TestDirectory, key: ?[]const u8) void {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        self.key = key;
    }

    fn count(self: *TestDirectory) usize {
        self.mutex.lockUncancelable(self.io);
        defer self.mutex.unlock(self.io);
        return self.reads;
    }
};

test "kept keys answer without the directory, and a changed key replaces them" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();

    const old = try zat.Keypair.fromSecretKey(.secp256k1, @splat(7));
    const new = try zat.Keypair.fromSecretKey(.secp256k1, @splat(9));
    var address = try std.Io.net.IpAddress.parse("127.0.0.1", 0);
    var directory: TestDirectory = .{ .io = io, .listener = try address.listen(io, .{ .reuse_address = true }), .key = try testMultibase(arena, old) };
    defer directory.listener.deinit(io);
    var serving = try io.concurrent(TestDirectory.serve, .{&directory});
    defer serving.cancel(io);
    var keys: SigningKeys = .init(std.heap.smp_allocator, io, try arena.print("http://127.0.0.1:{d}", .{directory.listener.socket.address.getPort()}));
    defer keys.deinit();

    const expectation: Expectation = .{ .audiences = &.{"did:web:api.example"}, .method = "fm.plyr.test" };
    const start: i64 = 1_800_000_000;
    const Signed = struct {
        fn token(a: std.mem.Allocator, pair: zat.Keypair, at: i64) ![]const u8 {
            return signTestToken(a, pair, .{ .iss = TestDirectory.did, .aud = "did:web:api.example", .exp = at + 60, .lxm = "fm.plyr.test" });
        }
    };

    for (0..5) |_| _ = try verifyWith(arena, start, try Signed.token(arena, old, start), expectation, &keys);
    try std.testing.expectEqual(1, directory.count());

    // a forged token doesn't send plyr to the directory while the key is this new
    try std.testing.expectError(error.BadSignature, verifyWith(arena, start + 1, try Signed.token(arena, new, start), expectation, &keys));
    try std.testing.expectEqual(1, directory.count());

    // the account changes its key: the new one works on its first request, and the old one stops
    directory.become(try testMultibase(arena, new));
    var now = start + 60;
    _ = try verifyWith(arena, now, try Signed.token(arena, new, now), expectation, &keys);
    try std.testing.expectError(error.BadSignature, verifyWith(arena, now, try Signed.token(arena, old, now), expectation, &keys));
    try std.testing.expectEqual(2, directory.count());

    // an account that is around has its key read again on the side
    directory.become(try testMultibase(arena, old));
    now += 6 * 60;
    _ = try verifyWith(arena, now, try Signed.token(arena, new, now), expectation, &keys);
    for (0..500) |_| {
        if (keys.kept.get(TestDirectory.did).?.read_at == now) break;
        try io.sleep(.fromMilliseconds(10), .awake);
    }
    try std.testing.expectError(error.BadSignature, verifyWith(arena, now, try Signed.token(arena, new, now), expectation, &keys));
    try std.testing.expectEqual(3, directory.count());

    // a key too old to trust isn't used even when the directory is down
    directory.become(null);
    now += signing_keys.gone_s;
    try std.testing.expectError(error.IssuerKeyUnavailable, verifyWith(arena, now, try Signed.token(arena, old, now), expectation, &keys));
}
