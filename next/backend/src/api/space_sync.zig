//! `GET /oauth/space-sync/client-metadata.json`: the client metadata of
//! plyr's space syncer (internal/space/sync_client.zig). Its URL is the
//! `client_id` the syncer's attestations name, and space hosts fetch it for
//! the key those attestations are signed with.

const std = @import("std");
const response = @import("response.zig");
const sync_client = @import("../internal/space/sync_client.zig");
const Exchange = @import("exchange.zig").Exchange;

pub fn metadata(request: *Exchange, allocator: std.mem.Allocator, config: sync_client.Config, cors: response.CorsPolicy, request_id: []const u8) !void {
    var public = cors;
    public.public = true;
    try response.jsonWithHeaders(request, .ok, try sync_client.metadataJson(allocator, config), request_id, public, &.{
        .{ .name = "cache-control", .value = "public, max-age=300" },
    });
}
