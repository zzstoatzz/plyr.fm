const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const list_track_chart = @import("../internal/application/list_track_chart.zig");
const TrackChartStore = @import("../internal/index/track_chart_store.zig").TrackChartStore;
const TrackStore = @import("../internal/index/track_store.zig").TrackStore;
const response = @import("response.zig");
const public_lists = @import("public_lists.zig");

pub fn tracks(
    request: *Exchange,
    allocator: std.mem.Allocator,
    copies: ?*public_lists.Copies,
    store: ?TrackChartStore,
    track_store: ?TrackStore,
    track_collection: []const u8,
    profile_collection: []const u8,
    like_collection: []const u8,
    cors: response.CorsPolicy,
    io: std.Io,
    request_id: []const u8,
) !void {
    try public_lists.answer(.chart, request, allocator, io, copies, Chart{
        .store = store,
        .named_tracks = .{ .store = track_store, .collection = track_collection },
        .track_collection = track_collection,
        .profile_collection = profile_collection,
        .like_collection = like_collection,
        .io = io,
    }, cors, request_id);
}

const Chart = struct {
    store: ?TrackChartStore,
    named_tracks: public_lists.NamedTracks,
    track_collection: []const u8,
    profile_collection: []const u8,
    like_collection: []const u8,
    io: std.Io,

    pub fn read(self: Chart, allocator: std.mem.Allocator, target: []const u8) list_track_chart.Result {
        const nanoseconds = std.Io.Timestamp.now(self.io, .real).nanoseconds;
        const now_us = if (nanoseconds >= 0)
            std.math.cast(i64, @divFloor(nanoseconds, 1000)) orelse -1
        else
            -1;
        return list_track_chart.execute(
            allocator,
            self.store,
            self.track_collection,
            self.profile_collection,
            self.like_collection,
            target,
            now_us,
        );
    }
};
