//! the artists a track features, for a single track's read

const std = @import("std");
const track = @import("../domain/track.zig");

/// featured artists with a known identity, in the record's order; unknown DIDs are left out
pub const detail_features =
    \\  COALESCE((SELECT json_agg(json_build_object('did', f.did, 'handle', fa.handle, 'display_name', fa.display_name) ORDER BY f.ord)
    \\    FROM unnest(v.featured_dids) WITH ORDINALITY AS f(did, ord)
    \\    JOIN plyr_index.actor_identities AS fa ON fa.did = f.did), '[]')::text
;

pub fn parse(allocator: std.mem.Allocator, raw: []const u8) ![]const track.Featured {
    const parsed = try std.json.parseFromSlice([]const track.Featured, allocator, raw, .{ .allocate = .alloc_always });
    return parsed.value;
}
