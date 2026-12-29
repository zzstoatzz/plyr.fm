//! A side worker's idle wait that ingest can end early.

const std = @import("std");

pub const Wake = struct {
    called: std.atomic.Value(bool) = .init(false),

    pub fn call(self: *Wake) void {
        self.called.store(true, .release);
    }

    /// Sleeps up to `ms`, returning as soon as `call` has been called.
    pub fn idle(self: *Wake, io: std.Io, ms: i64) !void {
        const slice_ms = 100;
        var waited: i64 = 0;
        while (waited < ms) : (waited += slice_ms) {
            if (self.called.swap(false, .acq_rel)) return;
            try io.sleep(std.Io.Duration.fromMilliseconds(slice_ms), .awake);
        }
    }
};

test "a call ends the idle wait at once" {
    var threaded = std.Io.Threaded.init(std.testing.allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    var wake: Wake = .{};
    wake.call();
    const started = std.Io.Timestamp.now(io, .awake).nanoseconds;
    try wake.idle(io, 60_000);
    try std.testing.expect(std.Io.Timestamp.now(io, .awake).nanoseconds - started < std.time.ns_per_s);
    try std.testing.expect(!wake.called.load(.acquire));
}
