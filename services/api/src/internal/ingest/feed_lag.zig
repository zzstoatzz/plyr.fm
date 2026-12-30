//! How late one feed delivers, measured against when things happened.
//!
//! A jetstream host stamps `time_us` when an event reaches it, so a host that
//! is itself behind looks current by its own clock. What it can't change is
//! the time inside an event: a commit's `rev`, or the `time` the account's own
//! server put on an identity or account event. Those last two reach every
//! subscriber, a few each second, so a quiet hour here still measures the feed.

const std = @import("std");
const zat = @import("zat");

/// Written by the feed's thread, read by the heartbeat's.
pub const FeedLag = struct {
    /// The newest moment this feed has shown us; 0 before `start`.
    seen_us: std.atomic.Value(i64) = .init(0),
    worst_us: std.atomic.Value(i64) = .init(0),

    pub fn start(self: *FeedLag, now_us: i64) void {
        self.seen_us.store(now_us, .release);
    }

    /// Call when an event arrives, before working on it.
    pub fn observe(self: *FeedLag, event: zat.JetstreamEvent, now_us: i64) void {
        // first, so a silence that this event ends still counts
        _ = self.worst_us.fetchMax(self.behind(now_us), .acq_rel);
        const at = happenedAt(event) orelse return;
        // a server whose clock runs ahead says nothing about this feed
        if (at <= now_us) _ = self.seen_us.fetchMax(at, .acq_rel);
    }

    /// The furthest behind this feed was since the last call. Null before `start`.
    pub fn takeWorst(self: *FeedLag, now_us: i64) ?i64 {
        if (self.seen_us.load(.acquire) == 0) return null;
        return @max(self.worst_us.swap(0, .acq_rel), self.behind(now_us));
    }

    fn behind(self: *const FeedLag, now_us: i64) i64 {
        return @max(0, now_us - self.seen_us.load(.acquire));
    }
};

/// When the event happened by the account's own server, in microseconds.
pub fn happenedAt(event: zat.JetstreamEvent) ?i64 {
    return switch (event) {
        .commit => |commit| revTime(commit.rev orelse return null),
        inline .identity, .account => |other| (zat.Datetime.parse(other.time orelse return null) orelse return null).micros,
    };
}

fn revTime(rev: []const u8) ?i64 {
    const tid = zat.Tid.parse(rev) orelse return null;
    return std.math.cast(i64, tid.timestamp());
}

fn account(time: []const u8, time_us: i64) zat.JetstreamEvent {
    return .{ .account = .{ .did = "did:plc:a", .time_us = time_us, .active = true, .time = time } };
}

test "a feed that is behind upstream shows it, though its own clock looks current" {
    const second = std.time.us_per_s;
    const noon: i64 = 1_798_632_000 * second; // 2026-12-30T12:00:00Z
    var lag: FeedLag = .{};
    try std.testing.expect(lag.takeWorst(noon) == null);
    lag.start(noon);
    lag.observe(account("2026-12-30T12:00:01.000Z", noon + second), noon + second);
    try std.testing.expectEqual(@as(?i64, second), lag.takeWorst(noon + second));

    // stamped as new by the host, four minutes after it happened
    lag.observe(account("2026-12-30T12:00:02.000Z", noon + 242 * second), noon + 242 * second);
    // caught up again before the heartbeat looked
    lag.observe(account("2026-12-30T12:04:03.000Z", noon + 243 * second), noon + 243 * second);
    try std.testing.expectEqual(@as(?i64, 241 * second), lag.takeWorst(noon + 243 * second));
    try std.testing.expectEqual(@as(?i64, 0), lag.takeWorst(noon + 243 * second));

    // silence counts, and a clock that runs ahead can't hide it
    lag.observe(account("2027-01-01T00:00:00.000Z", noon + 300 * second), noon + 300 * second);
    try std.testing.expectEqual(@as(?i64, 67 * second), lag.takeWorst(noon + 310 * second));
}

test "a commit's time is the one inside its rev" {
    const rev = zat.Tid.fromTimestamp(1_798_632_000_123_456, 7).str();
    const event: zat.JetstreamEvent = .{ .commit = .{
        .did = "did:plc:a",
        .time_us = 1_798_632_236_000_000,
        .rev = &rev,
        .operation = .create,
        .collection = "fm.plyr.track",
        .rkey = "3m",
    } };
    try std.testing.expectEqual(@as(?i64, 1_798_632_000_123_456), happenedAt(event));
}
