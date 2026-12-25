//! Radio over HTTP. `fm.plyr.unspecced.getRadioState` and `getRadioStations`
//! are next's methods; `/radio/state`, `/radio/state.json` and
//! `/radio/stations` answer the same at production's paths, for the external
//! clients, games and the plyr-radio adapter that already read them, so they
//! keep working when api.plyr.fm moves here. `/radio/{station}/listeners` is who
//! is tuned in: anyone may read it, and a playing player posts to be counted.

const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");
const query = @import("../internal/http/query.zig");
const radio = @import("../internal/radio/service.zig");
const station_module = @import("../internal/radio/station.zig");
const listeners_module = @import("../internal/radio/listeners.zig");
const service_auth = @import("../internal/atproto/service_auth.zig");
const xrpc = @import("xrpc.zig");

const log = std.log.scoped(.radio);
/// a session id and a service token
const maximum_beat_bytes = 8 * 1024;

pub const Presence = struct {
    listeners: *listeners_module.Listeners,
    /// how a signed-in player proves its account; null counts everyone as a guest
    identity: ?service_auth.Resolved,
};

pub const Route = union(enum) { state, stations, xrpc_state, xrpc_stations, listeners: *const station_module.Station };

pub fn match(track_collection: []const u8, path: []const u8) ?Route {
    if (std.mem.eql(u8, path, "/radio/state") or std.mem.eql(u8, path, "/radio/state.json")) return .state;
    if (std.mem.eql(u8, path, "/radio/stations")) return .stations;
    if (listenersStation(path)) |station| return .{ .listeners = station };
    const name = xrpc.unspeccedName(track_collection, path) orelse return null;
    if (std.mem.eql(u8, name, "getRadioState")) return .xrpc_state;
    if (std.mem.eql(u8, name, "getRadioStations")) return .xrpc_stations;
    return null;
}

fn listenersStation(path: []const u8) ?*const station_module.Station {
    const slug = std.mem.cutSuffix(u8, std.mem.cutPrefix(u8, path, "/radio/") orelse return null, "/listeners") orelse return null;
    return station_module.get(slug);
}

pub fn handle(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    service: ?radio.Service,
    presence: ?Presence,
    route: Route,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    if (route == .listeners) return handleListeners(request, allocator, io, presence, route.listeners, cors, request_id);
    if (request.method != .GET) return response.apiError(request, .method_not_allowed, request_id, cors);
    switch (route) {
        .listeners => unreachable,
        .stations, .xrpc_stations => {
            const body = try std.json.Stringify.valueAlloc(allocator, try radio.lineup(allocator), .{});
            return response.json(request, .ok, body, request_id, cors);
        },
        .state, .xrpc_state => {
            const parsed = parse(allocator, request.target, route == .xrpc_state) catch |err| switch (err) {
                error.OutOfMemory => return err,
                error.UnknownStation => return notFound(request, route, request_id, cors),
                else => return response.apiError(request, .invalid_request, request_id, cors),
            };
            const configured = service orelse return response.apiError(request, .service_unavailable, request_id, cors);
            const now_us = std.Io.Timestamp.now(io, .real).toMicroseconds();
            const body = configured.answer(allocator, parsed, now_us) catch |err| switch (err) {
                error.OutOfMemory => return err,
                error.CorruptProjection => return response.apiError(request, .internal_error, request_id, cors),
                else => return response.apiError(request, .service_unavailable, request_id, cors),
            };
            // every listener polls; let shared caches hold an answer briefly
            return response.jsonWithHeaders(request, .ok, body, request_id, cors, &.{
                .{ .name = "cache-control", .value = "public, max-age=2" },
            });
        },
    }
}

fn handleListeners(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    configured: ?Presence,
    station: *const station_module.Station,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    const presence = configured orelse return response.apiError(request, .service_unavailable, request_id, cors);
    const now_s = std.Io.Timestamp.now(io, .real).toSeconds();
    var signed_in = false;
    switch (request.method) {
        .GET => {},
        .POST => {
            const body = request.readBody(maximum_beat_bytes) catch return response.apiError(request, .invalid_request, request_id, cors);
            const beat = std.json.parseFromSliceLeaky(Beat, allocator, body, .{ .ignore_unknown_fields = true }) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => return response.apiError(request, .invalid_request, request_id, cors),
            };
            if (beat.session.len != 36) return response.apiError(request, .invalid_request, request_id, cors);
            const did = try account(allocator, io, presence, beat.serviceToken);
            signed_in = presence.listeners.beat(beat.session[0..36].*, station, did, now_s);
        },
        else => return response.apiError(request, .method_not_allowed, request_id, cors),
    }
    var answer = try presence.listeners.answer(allocator, station, now_s);
    answer.signed_in = signed_in;
    return response.json(request, .ok, try std.json.Stringify.valueAlloc(allocator, answer, .{}), request_id, cors);
}

const Beat = struct { session: []const u8, serviceToken: ?[]const u8 = null };

/// The account a beat proved, or null: one that can't be checked still listens, as a guest.
fn account(allocator: std.mem.Allocator, io: std.Io, presence: Presence, token: ?[]const u8) !?[]const u8 {
    const identity = presence.identity orelse return null;
    const verified = service_auth.verifyResolved(allocator, io, token orelse return null, identity) catch |err| switch (err) {
        error.OutOfMemory => return error.OutOfMemory,
        else => {
            log.info("a listener's account wasn't accepted: {t}", .{err});
            return null;
        },
    };
    return verified.issuer;
}

fn notFound(request: *Exchange, route: Route, request_id: []const u8, cors: response.CorsPolicy) !void {
    if (route == .xrpc_state) return response.json(request, .bad_request, "{\"error\":\"UnknownStation\",\"message\":\"unknown station\"}", request_id, cors);
    return response.apiError(request, .not_found, request_id, cors);
}

/// Production's names (`station`, `limit`, `catalog_only`) or XRPC's
/// (`station`, `limit`, `catalogOnly`). Unknown parameters are ignored, as
/// both production and XRPC do.
pub fn parse(allocator: std.mem.Allocator, target: []const u8, xrpc_names: bool) !radio.Service.Request {
    var slug: ?[]const u8 = null;
    var size: usize = radio.default_size;
    var catalog_only = false;
    var seen: [3]bool = .{ false, false, false };
    const catalog_name = if (xrpc_names) "catalogOnly" else "catalog_only";
    var pairs = query.Iterator.init(allocator, target);
    while (try pairs.next()) |pair| {
        if (std.mem.eql(u8, pair.name, "station")) {
            if (seen[0]) return error.InvalidQuery;
            seen[0] = true;
            slug = pair.value;
        } else if (std.mem.eql(u8, pair.name, "limit")) {
            if (seen[1] or pair.value.len == 0) return error.InvalidQuery;
            seen[1] = true;
            size = query.parseDecimal(usize, pair.value) catch return error.InvalidQuery;
            if (size < 1 or size > radio.max_size) return error.InvalidQuery;
        } else if (std.mem.eql(u8, pair.name, catalog_name)) {
            if (seen[2]) return error.InvalidQuery;
            seen[2] = true;
            catalog_only = parseBool(pair.value) orelse return error.InvalidQuery;
        }
    }
    const station = station_module.get(slug) orelse return error.UnknownStation;
    return .{ .station = station, .size = size, .catalog_only = catalog_only };
}

fn parseBool(text: []const u8) ?bool {
    inline for (.{ "true", "1", "yes", "on" }) |word| if (std.ascii.eqlIgnoreCase(text, word)) return true;
    inline for (.{ "false", "0", "no", "off" }) |word| if (std.ascii.eqlIgnoreCase(text, word)) return false;
    return null;
}

test "radio answers at production's paths and as XRPC methods" {
    try std.testing.expectEqual(Route.state, match("fm.plyr.track", "/radio/state").?);
    try std.testing.expectEqual(Route.state, match("fm.plyr.track", "/radio/state.json").?);
    try std.testing.expectEqual(Route.stations, match("fm.plyr.track", "/radio/stations").?);
    try std.testing.expectEqual(Route.xrpc_state, match("fm.plyr.track", "/xrpc/fm.plyr.unspecced.getRadioState").?);
    try std.testing.expectEqual(Route.xrpc_stations, match("fm.plyr.track", "/xrpc/fm.plyr.unspecced.getRadioStations").?);
    try std.testing.expectEqualStrings("deep-cuts", match("fm.plyr.track", "/radio/deep-cuts/listeners").?.listeners.slug);
    try std.testing.expect(match("fm.plyr.track", "/radio/jazz/listeners") == null);
    try std.testing.expect(match("fm.plyr.track", "/radio/loved/listen") == null);
    try std.testing.expect(match("fm.plyr.track", "/xrpc/fm.plyr.dev.unspecced.getRadioState") == null);
}

test "state parameters: defaults, both spellings, and bounds" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const default = try parse(a, "/radio/state", false);
    try std.testing.expectEqualStrings("loved", default.station.slug);
    try std.testing.expectEqual(radio.default_size, default.size);
    try std.testing.expect(!default.catalog_only);
    const legacy = try parse(a, "/radio/state?station=deep-cuts&limit=10&catalog_only=true", false);
    try std.testing.expectEqualStrings("deep-cuts", legacy.station.slug);
    try std.testing.expectEqual(@as(usize, 10), legacy.size);
    try std.testing.expect(legacy.catalog_only);
    try std.testing.expect((try parse(a, "/x?station=firehose&catalogOnly=false&extra=1", true)).station.live != null);
    try std.testing.expectError(error.UnknownStation, parse(a, "/radio/state?station=jazz", false));
    try std.testing.expectError(error.InvalidQuery, parse(a, "/radio/state?limit=76", false));
    try std.testing.expectError(error.InvalidQuery, parse(a, "/radio/state?limit=0", false));
    try std.testing.expectError(error.InvalidQuery, parse(a, "/radio/state?catalog_only=maybe", false));
    try std.testing.expectError(error.InvalidQuery, parse(a, "/radio/state?station=a&station=b", false));
}

test {
    _ = @import("../internal/radio/station.zig");
    _ = @import("../internal/radio/sampler.zig");
    _ = @import("../internal/radio/clock.zig");
    _ = @import("../internal/radio/live.zig");
    _ = @import("../internal/radio/service.zig");
    _ = @import("../internal/radio/memory.zig");
    _ = @import("../internal/radio/listeners.zig");
    _ = @import("../internal/radio/postgres_store.zig");
}
