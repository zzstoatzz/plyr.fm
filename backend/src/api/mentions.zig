//! `getTrackMentions`: records in other apps that point at a track, from
//! internal/application/track_mentions.zig.

const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const response = @import("response.zig");
const get_track = @import("../internal/application/get_track.zig");
const track_mentions = @import("../internal/application/track_mentions.zig");
const TrackStore = @import("../internal/index/track_store.zig").TrackStore;

pub fn trackMentions(
    request: *Exchange,
    allocator: std.mem.Allocator,
    io: std.Io,
    store: ?TrackStore,
    collection: []const u8,
    mentions: ?*track_mentions.Mentions,
    cors: response.CorsPolicy,
    id: []const u8,
    request_id: []const u8,
) !void {
    const track = switch (get_track.execute(allocator, store, collection, id)) {
        .found => |value| value,
        .invalid_id => return response.apiError(request, .invalid_request, request_id, cors),
        .not_found => return response.apiError(request, .not_found, request_id, cors),
        .internal_error => return response.apiError(request, .internal_error, request_id, cors),
        .unavailable => return response.apiError(request, .service_unavailable, request_id, cors),
    };
    const list = if (mentions) |shared| try track_mentions.forTrack(shared, allocator, io, collection, track) else "[]";
    const body = try std.fmt.allocPrint(allocator, "{{\"mentions\":{s}}}", .{list});
    try response.json(request, .ok, body, request_id, cors);
}
