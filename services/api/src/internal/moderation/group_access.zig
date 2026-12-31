//! The group’s member role can admit peers. Ask the host on every queue request.

const std = @import("std");
const service_auth = @import("../atproto/service_auth.zig");
const zat = @import("zat");

pub const method = "org.atgrp.listJoinRequests";
pub const proof_header = "x-group-proof";
const maximum_proof_bytes = 4 * 1024;

pub const Config = struct {
    /// the host's origin, e.g. `https://groups.zat.dev`
    origin: []const u8,
    /// the host's service DID, the proof's audience
    service_did: []const u8,
    /// the DID of the group whose moderators may moderate
    group: []const u8,

    pub fn fromEnvironment() error{InvalidModerationGroup}!?Config {
        return init(getenv("MODERATION_GROUP_HOST"), getenv("MODERATION_GROUP_HOST_DID"), getenv("MODERATION_GROUP_DID"));
    }

    /// All three are set or none is; null is no group.
    pub fn init(origin: ?[]const u8, service_did: ?[]const u8, group: ?[]const u8) error{InvalidModerationGroup}!?Config {
        if (origin == null and service_did == null and group == null) return null;
        const config: Config = .{
            .origin = origin orelse return error.InvalidModerationGroup,
            .service_did = service_did orelse return error.InvalidModerationGroup,
            .group = group orelse return error.InvalidModerationGroup,
        };
        if (zat.Did.parse(config.service_did) == null or zat.Did.parse(config.group) == null) return error.InvalidModerationGroup;
        const uri = std.Uri.parse(config.origin) catch return error.InvalidModerationGroup;
        if (uri.host == null or uri.query != null or uri.fragment != null or !uri.path.isEmpty()) return error.InvalidModerationGroup;
        if (!std.mem.eql(u8, uri.scheme, "https") and !std.mem.startsWith(u8, config.origin, "http://127.0.0.1:")) return error.InvalidModerationGroup;
        return config;
    }
};

fn getenv(name: [*:0]const u8) ?[]const u8 {
    return std.mem.span(std.c.getenv(name) orelse return null);
}

pub const Answer = enum {
    allowed,
    refused,
    /// the host gave no answer: callers refuse too, but say why
    unavailable,
};

pub fn check(allocator: std.mem.Allocator, io: std.Io, config: Config, keys: *service_auth.SigningKeys, caller: []const u8, proof: ?[]const u8) error{OutOfMemory}!Answer {
    const token = proof orelse return .refused;
    if (token.len > maximum_proof_bytes) return .refused;
    const issuer = service_auth.verifyWith(allocator, std.Io.Timestamp.now(io, .real).toSeconds(), token, .{
        .audiences = &.{config.service_did},
        .method = method,
    }, keys) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        error.IssuerKeyUnavailable => return .unavailable,
        else => return .refused,
    };
    defer allocator.free(issuer);
    if (!std.mem.eql(u8, caller, issuer)) return .refused;
    var transport = zat.HttpTransport.init(io, allocator);
    defer transport.deinit();
    // DIDs are restricted to [A-Za-z0-9._:%-], all query-safe.
    const result = transport.fetch(.{
        .url = try allocator.print("{s}/xrpc/{s}?group={s}&limit=1", .{ config.origin, method, config.group }),
        .authorization = try allocator.print("Bearer {s}", .{token}),
        .accept = "application/json",
        .max_response_size = 256 * 1024,
        .on_redirect = .refuse,
        .deadline_ns = 5 * std.time.ns_per_s,
    }) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => {
            std.log.warn("group host unreachable: {s}", .{@errorName(err)});
            return .unavailable;
        },
    };
    defer transport.allocator.free(result.body);
    if (result.status != .ok) return answerFor(result.status);
    return listAnswer(allocator, result.body);
}

fn listAnswer(allocator: std.mem.Allocator, body: []const u8) Answer {
    const page = std.json.parseFromSlice(struct { requests: []const struct {} }, allocator, body, .{ .ignore_unknown_fields = true }) catch return .unavailable;
    defer page.deinit();
    return .allowed;
}

fn answerFor(status: std.http.Status) Answer {
    return switch (status) {
        // a bad proof, a missing role or membership, or no such group
        .bad_request, .unauthorized, .forbidden, .not_found => .refused,
        else => .unavailable,
    };
}

const testing = std.testing;

test "only a valid requests page allows" {
    try testing.expectEqual(Answer.allowed, listAnswer(testing.allocator, "{\"requests\":[{\"message\":\"hello\"}]}"));
    try testing.expectEqual(Answer.allowed, listAnswer(testing.allocator, "{\"requests\":[]}"));
    try testing.expectEqual(Answer.unavailable, listAnswer(testing.allocator, "{}"));
    try testing.expectEqual(Answer.unavailable, listAnswer(testing.allocator, "<html>sign in</html>"));
    for ([_]std.http.Status{ .bad_request, .unauthorized, .forbidden, .not_found }) |status| try testing.expectEqual(Answer.refused, answerFor(status));
    for ([_]std.http.Status{ .no_content, .found, .too_many_requests, .internal_server_error, .bad_gateway }) |status| try testing.expectEqual(Answer.unavailable, answerFor(status));
}

test "the group is configured whole or not at all" {
    try testing.expectEqual(@as(?Config, null), try Config.init(null, null, null));
    _ = (try Config.init("https://groups.example", "did:web:groups.example", "did:plc:group")).?;
    _ = (try Config.init("http://127.0.0.1:2600", "did:web:localhost", "did:plc:group")).?;
    try testing.expectError(error.InvalidModerationGroup, Config.init("https://groups.example", null, "did:plc:group"));
    for ([_][]const u8{ "http://groups.example", "https://groups.example/path", "groups.example", "https://groups.example?x=1" }) |origin|
        try testing.expectError(error.InvalidModerationGroup, Config.init(origin, "did:web:groups.example", "did:plc:group"));
}
