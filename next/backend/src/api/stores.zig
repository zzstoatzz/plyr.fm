//! `checkStorefront`: is the web address an artist typed for their store a
//! storefront that can sign that store's receipts? Browsers can't read most
//! storefronts' DID documents themselves (no CORS), so the appview looks.

const std = @import("std");
const zat = @import("zat");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");
const query = @import("../internal/http/query.zig");
const providers = @import("../internal/space/providers.zig");
const space_network = @import("../internal/space/network.zig");
const ManagedSpaceConfig = @import("../internal/space/managed_space.zig").Config;

pub fn checkStorefront(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    space: ?ManagedSpaceConfig,
    caches: ?*space_network.Caches,
    cors: response.CorsPolicy,
    request_id: []const u8,
) !void {
    var provider: ?[]const u8 = null;
    var storefront: ?[]const u8 = null;
    var pairs = query.Iterator.init(allocator, request.target);
    while (pairs.next() catch return response.apiError(request, .invalid_request, request_id, cors)) |pair| {
        if (std.mem.eql(u8, pair.name, "provider")) provider = pair.value;
        if (std.mem.eql(u8, pair.name, "storefront")) storefront = pair.value;
    }
    const id = provider orelse return response.apiError(request, .invalid_request, request_id, cors);
    const did = storefront orelse return response.apiError(request, .invalid_request, request_id, cors);
    if (zat.Did.parse(did) == null) return response.apiError(request, .invalid_request, request_id, cors);

    var network = space_network.Network.init(io, allocator, if (space) |config| config.plc_url else "https://plc.directory");
    defer network.deinit();
    network.caches = caches;
    network.deadline_ns = std.Io.Clock.awake.now(io).nanoseconds + 8 * std.time.ns_per_s;
    const result = try providers.checkStorefront(allocator, &providers.builtin, network.records(), id, did);
    if (result == .unknown_provider) return response.apiError(request, .invalid_request, request_id, cors);
    const body = try std.json.Stringify.valueAlloc(allocator, .{ .result = @tagName(result) }, .{});
    try response.json(request, .ok, body, request_id, cors);
}
