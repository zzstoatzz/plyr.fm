//! HTTP surface of the confidential OAuth client signer.
//!
//! - `GET /oauth/jwks.json`: the public client authentication key, which
//!   the confidential client metadata names as its `jwks_uri`.
//! - `POST /oauth/client-assertion` `{"aud":"https://<issuer>"}`: one
//!   short-lived client assertion for that authorization server, for the
//!   browser to attach to its own PAR, token and revocation requests.
//!
//! See `internal/oauth/client_signer.zig` for why this is safe to expose.

const std = @import("std");
const zat = @import("zat");
const response = @import("response.zig");
const client_signer = @import("../internal/oauth/client_signer.zig");
const safe_endpoint = @import("../internal/net/safe_endpoint.zig");
const pinned_tls = @import("../internal/net/pinned_tls.zig");
const Exchange = @import("exchange.zig").Exchange;

const http = std.http;
const Signer = client_signer.Signer;

const maximum_body_bytes = 1024;
const user_agent = "plyr-oauth-client/1.0 (+https://next.plyr.fm/docs/remembered-sign-in)";

pub fn jwks(
    request: *Exchange,
    signer: *Signer,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    try response.jsonWithHeaders(request, .ok, signer.jwks, request_id, cors, &.{
        .{ .name = "cache-control", .value = "public, max-age=300" },
    });
}

pub fn clientAssertion(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    signer: *Signer,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    const no_store: []const http.Header = &.{.{ .name = "cache-control", .value = "no-store" }};
    if (!response.hasExactRequestOrigin(request, signer.config.origin)) {
        try response.apiErrorWithHeaders(request, .forbidden, request_id, cors, no_store);
        return;
    }
    const response_cors = try response.captureCors(request, allocator, cors);
    const now = std.Io.Timestamp.now(io, .real).toSeconds();
    var bucket_buffer: [32]u8 = undefined;
    const bucket = client_signer.clientBucket(&bucket_buffer, clientAddress(request));
    if (!signer.rate.allow(signer.allocator, io, bucket, now)) {
        try response.apiErrorWithHeaders(request, .rate_limited, request_id, response_cors, &.{
            .{ .name = "cache-control", .value = "no-store" },
            .{ .name = "retry-after", .value = "60" },
        });
        return;
    }

    const aud = readAudience(request, allocator) catch {
        try response.apiErrorWithHeaders(request, .invalid_request, request_id, response_cors, no_store);
        return;
    };
    if (!client_signer.validAudience(aud)) {
        try response.apiErrorWithHeaders(request, .invalid_request, request_id, response_cors, no_store);
        return;
    }
    switch (signer.issuers.lookup(io, aud, now)) {
        .verified => {},
        .refused => {
            try response.apiErrorWithHeaders(request, .upstream_failure, request_id, response_cors, no_store);
            return;
        },
        .unknown => {
            if (!signer.beginVerification()) {
                try response.apiErrorWithHeaders(request, .service_unavailable, request_id, response_cors, &.{
                    .{ .name = "cache-control", .value = "no-store" },
                    .{ .name = "retry-after", .value = "5" },
                });
                return;
            }
            defer signer.endVerification();
            verifyIssuer(allocator, io, aud) catch |err| {
                std.log.info("client assertion refused for {s}: {s}", .{ aud, @errorName(err) });
                signer.issuers.remember(signer.allocator, io, aud, false, now);
                try response.apiErrorWithHeaders(request, .upstream_failure, request_id, response_cors, no_store);
                return;
            };
            signer.issuers.remember(signer.allocator, io, aud, true, now);
        },
    }

    const assertion = try signer.sign(allocator, aud);
    const body = try std.json.Stringify.valueAlloc(allocator, .{
        .client_assertion_type = client_signer.assertion_type,
        .client_assertion = assertion,
    }, .{});
    try response.jsonWithHeaders(request, .ok, body, request_id, response_cors, no_store);
}

fn readAudience(request: *Exchange, allocator: std.mem.Allocator) ![]const u8 {
    const body = try request.readBody(maximum_body_bytes);
    const parsed = try std.json.parseFromSliceLeaky(
        struct { aud: []const u8 },
        allocator,
        body,
        .{ .ignore_unknown_fields = false },
    );
    return parsed.aud;
}

/// Fly's edge sets `fly-client-ip` and overwrites any client-sent copy. Off
/// Fly every caller shares one bucket, which only ever makes the limit
/// stricter.
fn clientAddress(request: *const Exchange) []const u8 {
    return request.header("fly-client-ip") orelse "unknown";
}

/// The audience must publish atproto authorization server metadata that
/// names itself as issuer and supports `private_key_jwt` with ES256 (zat
/// validates the whole atproto profile). Fetched address-pinned past SSRF
/// checks, with no redirects.
fn verifyIssuer(allocator: std.mem.Allocator, io: std.Io, issuer: []const u8) !void {
    var endpoint = try safe_endpoint.resolve(io, allocator, issuer);
    defer endpoint.deinit(allocator);
    var transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent);
    defer transport.deinit();
    transport.head_deadline_ns = 5 * std.time.ns_per_s;
    try pinned_tls.prepare(io, &transport);
    var metadata = try zat.oauth.fetchAuthorizationServerMetadataResolved(
        allocator,
        &transport,
        issuer,
        endpoint.connection(),
    );
    metadata.deinit(allocator);
}

test {
    _ = client_signer;
}

fn testSigner() !Signer {
    return Signer.init(std.testing.allocator, std.testing.io, .{
        .client_id = "https://next.plyr.fm/oauth-confidential-client-metadata.json",
        .origin = "https://next.plyr.fm",
        .keypair = try client_signer.Config.parseSecretKey("4242424242424242424242424242424242424242424242424242424242424242"),
    });
}

fn post(arena: std.mem.Allocator, signer: *Signer, origin: ?[]const u8, ip: []const u8, body: []const u8) !Exchange {
    var headers: std.ArrayList(http.Header) = .empty;
    if (origin) |value| try headers.append(arena, .{ .name = "Origin", .value = value });
    try headers.append(arena, .{ .name = "Fly-Client-IP", .value = ip });
    var exchange = Exchange.initTest(arena, .POST, "/oauth/client-assertion", headers.items, body);
    try clientAssertion(&exchange, arena, std.testing.io, signer, .{ .allowed_origins = "https://next.plyr.fm" }, "req_test");
    return exchange;
}

test "the signer answers only the web app's origin, and only for an https origin audience" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var signer = try testSigner();
    defer signer.deinit();

    const body = "{\"aud\":\"https://bsky.social\"}";
    try std.testing.expectEqual(http.Status.forbidden, (try post(arena, &signer, null, "a", body)).response.?.status);
    try std.testing.expectEqual(http.Status.forbidden, (try post(arena, &signer, "https://evil.example", "a", body)).response.?.status);
    try std.testing.expectEqual(http.Status.forbidden, (try post(arena, &signer, "https://next.plyr.fm.evil.example", "a", body)).response.?.status);
    for ([_][]const u8{ "{\"aud\":\"https://bsky.social/oauth/token\"}", "{\"aud\":\"http://bsky.social\"}", "{}", "not json", "{\"aud\":\"https://bsky.social\",\"sub\":\"x\"}" }) |bad| {
        try std.testing.expectEqual(http.Status.bad_request, (try post(arena, &signer, "https://next.plyr.fm", "a", bad)).response.?.status);
    }
}

test "a verified issuer gets a no-store assertion until the address runs out of budget" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var signer = try testSigner();
    defer signer.deinit();
    // stands in for a metadata fetch that already succeeded
    const now = std.Io.Timestamp.now(std.testing.io, .real).toSeconds();
    signer.issuers.remember(signer.allocator, std.testing.io, "https://bsky.social", true, now);

    const ok = try post(arena, &signer, "https://next.plyr.fm", "203.0.113.9", "{\"aud\":\"https://bsky.social\"}");
    const answer = ok.response.?;
    try std.testing.expectEqual(http.Status.ok, answer.status);
    try std.testing.expect(std.mem.indexOf(u8, answer.body, "\"client_assertion_type\":\"urn:ietf:params:oauth:client-assertion-type:jwt-bearer\"") != null);
    var no_store = false;
    for (answer.headers) |header| {
        if (std.ascii.eqlIgnoreCase(header.name, "cache-control") and std.mem.eql(u8, header.value, "no-store")) no_store = true;
    }
    try std.testing.expect(no_store);

    var index: u32 = 1;
    while (index < client_signer.rate_limit_per_window) : (index += 1) {
        _ = try post(arena, &signer, "https://next.plyr.fm", "203.0.113.9", "{\"aud\":\"https://bsky.social\"}");
    }
    try std.testing.expectEqual(http.Status.too_many_requests, (try post(arena, &signer, "https://next.plyr.fm", "203.0.113.9", "{\"aud\":\"https://bsky.social\"}")).response.?.status);
    try std.testing.expectEqual(http.Status.ok, (try post(arena, &signer, "https://next.plyr.fm", "198.51.100.4", "{\"aud\":\"https://bsky.social\"}")).response.?.status);
}

test "an audience that failed verification is refused without a refetch, and a busy verifier sheds load" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var signer = try testSigner();
    defer signer.deinit();
    const now = std.Io.Timestamp.now(std.testing.io, .real).toSeconds();
    signer.issuers.remember(signer.allocator, std.testing.io, "https://silent.example", false, now);
    try std.testing.expectEqual(http.Status.bad_gateway, (try post(arena, &signer, "https://next.plyr.fm", "a", "{\"aud\":\"https://silent.example\"}")).response.?.status);

    var held: u32 = 0;
    while (held < client_signer.max_concurrent_verifications) : (held += 1) _ = signer.beginVerification();
    try std.testing.expectEqual(http.Status.service_unavailable, (try post(arena, &signer, "https://next.plyr.fm", "a", "{\"aud\":\"https://unverified.example\"}")).response.?.status);
}

test "the jwks is the public half of the signing key" {
    var arena_state = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena_state.deinit();
    var signer = try testSigner();
    defer signer.deinit();
    var exchange = Exchange.initTest(arena_state.allocator(), .GET, "/oauth/jwks.json", &.{}, "");
    try jwks(&exchange, &signer, .{ .allowed_origins = "" }, "req_test");
    const body = exchange.response.?.body;
    try std.testing.expect(std.mem.indexOf(u8, body, "\"kty\":\"EC\"") != null);
    try std.testing.expect(std.mem.indexOf(u8, body, "\"d\"") == null);
}
