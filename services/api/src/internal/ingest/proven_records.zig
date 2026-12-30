//! Which records this process already proved, and at which revision, so the
//! slower feed's copy of an event doesn't cost the author's PDS another fetch.
//!
//! Only a shortcut: the projection refuses replays and older revisions by
//! itself, which is what holds across processes and restarts.

const std = @import("std");
const zat = @import("zat");
const lru = @import("../cache/lru.zig");

const Rev = [13]u8;

pub const ProvenRecords = struct {
    revs: lru.Lru(Rev),

    pub fn init(allocator: std.mem.Allocator, io: std.Io) ProvenRecords {
        return .{ .revs = .init(allocator, io, 4096) };
    }

    pub fn deinit(self: *ProvenRecords) void {
        self.revs.deinit();
    }

    /// Whether the state already kept for this record includes this event.
    pub fn covers(self: *ProvenRecords, commit: zat.jetstream.CommitEvent) bool {
        const rev = commit.rev orelse return false;
        var buffer: [key_size]u8 = undefined;
        const proven = self.revs.get(key(&buffer, commit) orelse return false) orelse return false;
        return zat.Tid.parse(rev) != null and std.mem.order(u8, rev, &proven) != .gt;
    }

    /// Call only once the state proven at `rev` is stored.
    pub fn keep(self: *ProvenRecords, commit: zat.jetstream.CommitEvent, rev: []const u8) void {
        if (rev.len != @sizeOf(Rev)) return;
        var buffer: [key_size]u8 = undefined;
        const name = key(&buffer, commit) orelse return;
        // both feeds may prove one record at once; the newer proof stays
        if (self.revs.get(name)) |kept| if (std.mem.order(u8, rev, &kept) != .gt) return;
        // forgetting only costs a second proof
        self.revs.put(name, rev[0..@sizeOf(Rev)].*) catch {};
    }

    /// A DID, a collection and a record key at their longest.
    const key_size = 2048 + 317 + 512 + 2;

    fn key(buffer: []u8, commit: zat.jetstream.CommitEvent) ?[]const u8 {
        return std.mem.print(buffer, "{s}/{s}/{s}", .{ commit.did, commit.collection, commit.rkey }) catch null;
    }
};

test "the second copy of an event is known, and a newer event never is" {
    var proven = ProvenRecords.init(std.testing.allocator, std.testing.io);
    defer proven.deinit();
    var commit: zat.jetstream.CommitEvent = .{
        .did = "did:plc:a",
        .time_us = 1,
        .rev = "3m222222222b2",
        .operation = .create,
        .collection = "fm.plyr.track",
        .rkey = "3m",
    };
    try std.testing.expect(!proven.covers(commit));
    proven.keep(commit, "3m222222222b2");
    try std.testing.expect(proven.covers(commit));

    // the slower feed's older event for the same record
    commit.rev = "3m222222222a2";
    try std.testing.expect(proven.covers(commit));
    // an older proof that finished late doesn't move it back
    proven.keep(commit, "3m222222222a2");
    commit.rev = "3m222222222b2";
    try std.testing.expect(proven.covers(commit));

    commit.rev = "3m222222222c2";
    commit.operation = .delete;
    try std.testing.expect(!proven.covers(commit));
    // a proof from before the event leaves it to the other feed
    proven.keep(commit, "3m222222222b2");
    try std.testing.expect(!proven.covers(commit));
    commit.rev = null;
    try std.testing.expect(!proven.covers(commit));
    commit.rev = "3m222222222b2";
    commit.rkey = "other";
    try std.testing.expect(!proven.covers(commit));
}
