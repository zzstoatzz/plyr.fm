const std = @import("std");
const zat = @import("zat");
const track_id = @import("../identity/track_id.zig");

pub const max_tracks = 200;
pub const max_counter = 9_007_199_254_740_991;
pub const max_position_ms = 24 * 60 * 60 * 1000;

pub const Track = struct {
    id: []const u8,
    uri: []const u8,
    cid: []const u8,
    durationMs: u64,
    key: ?[]const u8 = null,
    from: ?Source = null,

    /// Written without `from` when there is none, so everything else keeps the bytes it had before tracks said it.
    pub fn jsonStringify(self: Track, writer: anytype) !void {
        const bare = .{ .id = self.id, .uri = self.uri, .cid = self.cid, .durationMs = self.durationMs, .key = self.key };
        if (self.from) |from|
            try writer.write(.{ .id = bare.id, .uri = bare.uri, .cid = bare.cid, .durationMs = bare.durationMs, .key = bare.key, .from = from })
        else
            try writer.write(bare);
    }
};
/// What a picked track was queued with: an album or a list, by the name people saw. The id tells two queued copies
/// apart. A track queued by itself has none, and so does everything after `explicitEnd`, which `label` names.
pub const Source = struct { id: []const u8, label: []const u8 };

pub const Repeat = enum { off, all, one };
pub const TailKind = enum { collection, generated };
pub const Output = struct { clientId: []const u8, connectionId: []const u8 };
/// An open client of the account (a tab, the app), named for the "play on" list. Never saved.
pub const Device = struct { clientId: []const u8, connectionId: []const u8, label: []const u8 = "" };
pub const max_devices = 8;
pub const max_label_bytes = 40;
/// The play in progress: the id its play count and scrobble are filed under, and how much of it was heard. The device
/// playing reports it, and whichever device plays next picks it up, so one listen counts once however many play it.
pub const Listen = struct { id: []const u8, startedAtMs: i64, heardMs: u64 };
/// How often the playing device reports. A longer silence says nothing about whether anyone still hears it.
pub const report_interval_ms = 5_000;
pub const Personal = struct {
    explicitEnd: u32,
    tailKind: ?TailKind = null,
    label: ?[]const u8 = null,
    repeat: Repeat = .off,
    keepPlaying: bool = true,
    cursor: ?[]const u8 = null,
    output: ?Output = null,
    disconnected: bool = false,
    devices: []const Device = &.{},
    listen: ?Listen = null,
};
pub const Client = struct {
    id: []const u8 = "",
    connection: []const u8 = "",
    internal: bool = false,
    resumePlaying: bool = false,
    label: []const u8 = "",
};

pub const State = struct {
    epoch: []const u8,
    revision: u64,
    queue: []const Track,
    index: u32,
    occurrence: u64,
    playing: bool,
    positionMs: u64,
    updatedAtMs: i64,
    /// Which version of the jam's records its people write, fixed when it starts.
    recordsVersion: ?u32 = null,
    personal: ?Personal = null,
};

pub const Action = enum { play, pause, seek, replaceQueue, selectTrack, enqueue, removeEntry, removeEntries, restoreEntries, moveEntry, playContext, clearPicks, shufflePicks, setRepeat, setContinuation, appendContinuation, advance, progress, connected, disconnected, transfer };
pub const Command = struct {
    id: []const u8,
    epoch: []const u8,
    expectedRevision: u64,
    occurrence: u64,
    action: Action,
    playing: ?bool = null,
    positionMs: ?u64 = null,
    queue: ?[]const Track = null,
    index: ?u32 = null,
    entry: ?Track = null,
    entryKey: ?[]const u8 = null,
    /// removeEntries: the tracks to take out, whichever of them are still to come
    entryKeys: ?[]const []const u8 = null,
    beforeKey: ?[]const u8 = null,
    /// restoreEntries: what all of `queue` came from
    from: ?Source = null,
    /// restoreEntries: they were the list being played, after the picks
    tail: ?bool = null,
    label: ?[]const u8 = null,
    repeat: ?Repeat = null,
    keepPlaying: ?bool = null,
    cursor: ?[]const u8 = null,
    expectedOutput: ?[]const u8 = null,
    /// false: play, selectTrack and advance act on the device already playing instead of moving the sound here
    moveOutput: ?bool = null,
    /// transfer: the client id the sound moves to; none = the sender
    target: ?[]const u8 = null,
    /// progress: the play the sender is counting
    listen: ?Listen = null,
};

pub const Outcome = enum { applied, noop, duplicate, conflict, forbidden, invalid };
pub const Result = struct { outcome: Outcome, state: State };

/// A device name a client chose: short, valid UTF-8, no control characters.
pub fn deviceLabel(value: []const u8) bool {
    if (value.len > max_label_bytes or !std.unicode.utf8ValidateSlice(value)) return false;
    for (value) |byte| if (byte < 0x20 or byte == 0x7f) return false;
    return true;
}

pub fn validListen(listen: Listen) bool {
    return boundedId(listen.id) and listen.startedAtMs >= 0 and listen.startedAtMs <= max_counter and listen.heardMs <= max_position_ms;
}

pub fn validSource(source: Source) bool {
    return boundedId(source.id) and source.label.len > 0 and source.label.len <= 200 and std.unicode.utf8ValidateSlice(source.label);
}

pub fn boundedId(value: []const u8) bool {
    if (value.len == 0 or value.len > 64) return false;
    for (value) |byte| if (!std.ascii.isAlphanumeric(byte) and byte != '-' and byte != '_') return false;
    return true;
}

pub fn validateQueue(allocator: std.mem.Allocator, queue: []const Track, collection: []const u8) !bool {
    return validateReferences(allocator, queue, collection, false);
}

pub fn validateReferences(allocator: std.mem.Allocator, queue: []const Track, collection: []const u8, allow_unknown_duration: bool) !bool {
    if (queue.len > max_tracks) return false;
    for (queue) |track| {
        if (track.id.len > 2048 or track.uri.len > 1024 or track.cid.len > 128 or
            (!allow_unknown_duration and track.durationMs == 0) or track.durationMs > max_position_ms) return false;
        if (track.from) |from| if (!validSource(from)) return false;
        var uri_buffer: [1024]u8 = undefined;
        const uri = track_id.decodeAnyForm(&uri_buffer, track.id) catch return false;
        if (!std.mem.eql(u8, uri, track.uri)) return false;
        const parsed = zat.AtUri.parse(uri) orelse return false;
        if (!std.mem.eql(u8, parsed.collection() orelse return false, collection)) return false;
        const cid = zat.Cid.fromString(allocator, track.cid) catch |err| switch (err) {
            error.OutOfMemory => return err,
            else => return false,
        };
        defer allocator.free(cid.raw);
        if (cid.codec() != 0x71) return false;
    }
    return true;
}
