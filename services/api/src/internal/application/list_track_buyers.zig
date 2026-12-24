const std = @import("std");
const zat = @import("zat");
const track_id = @import("../identity/track_id.zig");
const buyers = @import("../space/buyers.zig");
const TrackStore = @import("../index/track_store.zig").TrackStore;

pub const Result = union(enum) {
    found: buyers.Page,
    invalid_id,
    not_found,
    internal_error,
    unavailable,
};

/// Who bought a public track, read from verified store receipts. A track in
/// no space, or one no receipt rule opens, lists nobody.
pub fn execute(
    allocator: std.mem.Allocator,
    track_store: ?TrackStore,
    track_collection: []const u8,
    id: []const u8,
    sources: ?buyers.Sources,
) Result {
    const decoded = allocator.alloc(u8, track_id.decodedLength(id)) catch return .unavailable;
    const uri = track_id.decode(decoded, id) catch return .invalid_id;
    const parsed = zat.AtUri.parse(uri) orelse return .invalid_id;
    if (!std.mem.eql(u8, parsed.collection() orelse return .invalid_id, track_collection)) return .not_found;
    const tracks = track_store orelse return .unavailable;
    const current = (tracks.getByUri(allocator, uri) catch |err| return switch (err) {
        error.CorruptProjection => .internal_error,
        error.IndexUnavailable, error.OutOfMemory => .unavailable,
    }) orelse return .not_found;
    if (current.projection.verification != .verified_repo) return .not_found;
    const empty: buyers.Page = .{ .data = &.{}, .goods = &.{} };
    const space = current.access.space_uri orelse return .{ .found = empty };
    // only the artist's own space: its policies are the artist's to set
    const prefix = allocator.print("at://{s}/space/", .{current.artist.did}) catch return .unavailable;
    if (!std.mem.startsWith(u8, space, prefix)) return .{ .found = empty };
    const wired = sources orelse return .{ .found = empty };
    const page = buyers.list(allocator, wired, current.artist.did, space) catch |err| switch (err) {
        error.OutOfMemory => return .unavailable,
        else => {
            std.log.warn("buyers of {s} unavailable: {}", .{ uri, err });
            return .unavailable;
        },
    };
    return .{ .found = page };
}
