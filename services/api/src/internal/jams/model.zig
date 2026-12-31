const std = @import("std");
const protocol = @import("protocol.zig");
const personal = @import("personal.zig");
const track_id = @import("../identity/track_id.zig");

pub const max_tracks = protocol.max_tracks;
pub const max_counter = protocol.max_counter;
pub const max_position_ms = protocol.max_position_ms;
pub const Track = protocol.Track;
pub const State = protocol.State;
pub const Action = protocol.Action;
pub const Command = protocol.Command;
pub const Outcome = protocol.Outcome;
pub const Result = protocol.Result;
pub const boundedId = protocol.boundedId;
pub const validateQueue = protocol.validateQueue;

pub fn validateState(allocator: std.mem.Allocator, state: State, collection: []const u8) !bool {
    if (state.personal != null) return personal.validate(allocator, state, collection);
    if (!boundedId(state.epoch) or state.revision > max_counter or state.occurrence > max_counter or
        state.updatedAtMs < 0 or state.updatedAtMs > max_counter or !try validateQueue(allocator, state.queue, collection)) return false;
    if (state.queue.len == 0) return state.index == 0 and !state.playing and state.positionMs == 0;
    return state.index < state.queue.len and state.positionMs <= state.queue[state.index].durationMs;
}

/// Every song says who added it: its key is `{did}/{record key}`, naming the record its adder wrote for it in the jam's
/// space. A song already in the jam keeps its key. One that comes without gets its sender's name and no record, except in a
/// jam whose people write records: there another app couldn't tell who added it. The same song can be in there twice, so each
/// one already there is used once, by the song that names it first. Null means the queue can't be taken.
pub fn named(allocator: std.mem.Allocator, current: []const protocol.Track, queue: []const protocol.Track, actor_did: []const u8, records: bool) !?[]const protocol.Track {
    const next = try allocator.dupe(protocol.Track, queue);
    // a jam's queue is one list
    for (next) |*track| track.from = null;
    const used = try allocator.alloc(bool, current.len);
    @memset(used, false);
    for (next) |track| {
        const key = track.key orelse continue;
        for (current, used) |known, *taken| {
            if (taken.* or known.key == null or !std.mem.eql(u8, known.uri, track.uri) or !std.mem.eql(u8, known.key.?, key)) continue;
            taken.* = true;
            break;
        } else if (!namedBy(key, actor_did)) return null;
    }
    const nobodys = try allocator.print("{s}/unrecorded", .{actor_did});
    for (next) |*track| {
        if (track.key != null) continue;
        track.key = for (current, used) |known, *taken| {
            if (taken.* or !std.mem.eql(u8, known.uri, track.uri)) continue;
            taken.* = true;
            break known.key;
        } else if (records) return null else nobodys;
    }
    return next;
}

fn namedBy(key: []const u8, did: []const u8) bool {
    return key.len > did.len + 1 and std.mem.startsWith(u8, key, did) and key[did.len] == '/' and boundedId(key[did.len + 1 ..]);
}

pub fn positionAt(state: State, now_ms: i64) u64 {
    if (state.personal != null) return personal.position(state, now_ms);
    if (state.queue.len == 0) return 0;
    const elapsed: u64 = if (state.playing and now_ms > state.updatedAtMs) @intCast(now_ms - state.updatedAtMs) else 0;
    return @min(state.queue[state.index].durationMs, state.positionMs +| elapsed);
}

/// Nothing is left of the song that's on. Apps say so within a quarter of a second of its end.
fn ranOut(state: State, now_ms: i64) bool {
    return state.queue.len > 0 and positionAt(state, now_ms) +| 250 >= state.queue[state.index].durationMs;
}

pub fn transition(allocator: std.mem.Allocator, state: State, command: Command, actor_did: []const u8, host_did: []const u8, now_ms: i64, collection: []const u8) !Result {
    return transitionAsClient(allocator, state, command, actor_did, host_did, now_ms, collection, .{});
}

pub fn transitionAsClient(allocator: std.mem.Allocator, state: State, command: Command, actor_did: []const u8, host_did: []const u8, now_ms: i64, collection: []const u8, client: protocol.Client) !Result {
    if (state.personal != null) {
        if (!std.mem.eql(u8, actor_did, host_did)) return .{ .outcome = .forbidden, .state = state };
        return personal.transition(allocator, state, command, client, now_ms, collection);
    }
    if (!boundedId(command.id) or !boundedId(command.epoch) or command.expectedRevision > max_counter or
        command.occurrence > max_counter or now_ms < state.updatedAtMs) return .{ .outcome = .invalid, .state = state };
    if (!std.mem.eql(u8, state.epoch, command.epoch) or state.occurrence != command.occurrence)
        return .{ .outcome = .conflict, .state = state };
    if (command.action == .seek and !std.mem.eql(u8, actor_did, host_did))
        return .{ .outcome = .forbidden, .state = state };
    const clean = switch (command.action) {
        .play, .pause => command.playing == null and command.positionMs == null and command.queue == null and command.index == null,
        .seek => command.playing == null and command.positionMs != null and command.positionMs.? <= max_position_ms and command.queue == null and command.index == null,
        .replaceQueue => command.queue != null and command.index != null and command.positionMs == null,
        .selectTrack => command.index != null and command.queue == null and command.positionMs == null,
        else => false,
    };
    if (!clean) return .{ .outcome = .invalid, .state = state };
    if (command.expectedRevision > state.revision) return .{ .outcome = .conflict, .state = state };
    if (command.action == .selectTrack and state.queue.len > 0 and command.index.? == state.index and (command.playing == null or command.playing.? == state.playing))
        return .{ .outcome = .noop, .state = state };
    const over = ranOut(state, now_ms);
    if ((command.action == .play and state.playing and !over) or (command.action == .pause and !state.playing))
        return .{ .outcome = .noop, .state = state };
    if (command.expectedRevision != state.revision or state.revision >= max_counter or state.occurrence >= max_counter)
        return .{ .outcome = .conflict, .state = state };
    var next = state;
    next.revision += 1;
    next.positionMs = positionAt(state, now_ms);
    next.updatedAtMs = now_ms;
    switch (command.action) {
        .play => {
            if (state.queue.len == 0) return .{ .outcome = .invalid, .state = state };
            next.playing = true;
            // play after a song has run out goes on to the next one, or starts the last one over
            if (over) {
                if (state.index + 1 < state.queue.len) next.index += 1;
                next.occurrence += 1;
                next.positionMs = 0;
            }
        },
        .pause => next.playing = false,
        .seek => {
            if (state.queue.len == 0) return .{ .outcome = .invalid, .state = state };
            next.positionMs = @min(command.positionMs.?, state.queue[state.index].durationMs);
        },
        .selectTrack => {
            if (command.index.? >= state.queue.len) return .{ .outcome = .invalid, .state = state };
            next.index = command.index.?;
            next.playing = command.playing orelse state.playing;
            if (next.index != state.index) {
                next.occurrence += 1;
                next.positionMs = 0;
            }
        },
        .replaceQueue => {
            const queue = command.queue.?;
            if (!try validateQueue(allocator, queue, collection) or
                (queue.len == 0 and command.index.? != 0) or
                (queue.len != 0 and command.index.? >= queue.len)) return .{ .outcome = .invalid, .state = state };
            // the same track by uri: an artist's edit doesn't restart it
            const same = state.queue.len > 0 and queue.len > 0 and
                std.mem.eql(u8, state.queue[state.index].uri, queue[command.index.?].uri);
            next.queue = try named(allocator, state.queue, queue, actor_did, state.recordsVersion != null) orelse return .{ .outcome = .invalid, .state = state };
            next.playing = command.playing orelse state.playing;
            next.index = command.index.?;
            if (!same) {
                next.occurrence += 1;
                next.positionMs = 0;
            }
            if (queue.len == 0) next.playing = false else next.positionMs = @min(next.positionMs, queue[next.index].durationMs);
        },
        else => return .{ .outcome = .invalid, .state = state },
    }
    return .{ .outcome = .applied, .state = next };
}

test "explicit pause converges but old track and epoch commands conflict" {
    const allocator = std.testing.allocator;
    const state: State = .{ .epoch = "epoch", .revision = 4, .queue = &.{}, .index = 0, .occurrence = 2, .playing = false, .positionMs = 0, .updatedAtMs = 100 };
    var command: Command = .{ .id = "pause1", .epoch = "epoch", .expectedRevision = 3, .occurrence = 2, .action = .pause };
    try std.testing.expectEqual(Outcome.noop, (try transition(allocator, state, command, "guest", "host", 150, "fm.plyr.dev.track")).outcome);
    command.occurrence = 1;
    try std.testing.expectEqual(Outcome.conflict, (try transition(allocator, state, command, "guest", "host", 150, "fm.plyr.dev.track")).outcome);
    command.occurrence = 2;
    command.epoch = "old";
    try std.testing.expectEqual(Outcome.conflict, (try transition(allocator, state, command, "guest", "host", 150, "fm.plyr.dev.track")).outcome);
}

test "selecting the current track cannot bypass host-only seek" {
    const a = std.testing.allocator;
    const queue = [_]Track{.{ .id = "unused", .uri = "unused", .cid = "unused", .durationMs = 60_000 }};
    const state: State = .{ .epoch = "epoch", .revision = 3, .queue = &queue, .index = 0, .occurrence = 1, .playing = false, .positionMs = 9000, .updatedAtMs = 100 };
    var command: Command = .{ .id = "select", .epoch = "epoch", .expectedRevision = 3, .occurrence = 1, .action = .selectTrack, .index = 0, .playing = true };
    const played = try transition(a, state, command, "guest", "host", 200, "fm.plyr.dev.track");
    try std.testing.expectEqual(Outcome.applied, played.outcome);
    try std.testing.expectEqual(@as(u64, 9000), played.state.positionMs);
    try std.testing.expectEqual(@as(u64, 1), played.state.occurrence);
    command.expectedRevision = 4;
    try std.testing.expectEqual(Outcome.noop, (try transition(a, played.state, command, "guest", "host", 250, "fm.plyr.dev.track")).outcome);
    command.action = .seek;
    command.positionMs = 0;
    command.index = null;
    command.playing = null;
    try std.testing.expectEqual(Outcome.forbidden, (try transition(a, played.state, command, "guest", "host", 250, "fm.plyr.dev.track")).outcome);
    command.action = .play;
    command.positionMs = null;
    command.expectedRevision = 99;
    try std.testing.expectEqual(Outcome.conflict, (try transition(a, played.state, command, "guest", "host", 250, "fm.plyr.dev.track")).outcome);
}

test "play after a song has run out goes on to the next one, and after the last one starts it over" {
    const a = std.testing.allocator;
    const song: Track = .{ .id = "unused", .uri = "unused", .cid = "unused", .durationMs = 60_000 };
    const queue = [_]Track{ song, song };
    // stopped at the end, or said to be playing by a jam whose host is asleep
    for ([_]bool{ false, true }) |playing| for ([_]u32{ 0, 1 }) |index| {
        const state: State = .{ .epoch = "epoch", .revision = 3, .queue = &queue, .index = index, .occurrence = 1, .playing = playing, .positionMs = 59_900, .updatedAtMs = 100 };
        const command: Command = .{ .id = "play", .epoch = "epoch", .expectedRevision = 3, .occurrence = 1, .action = .play };
        const played = try transition(a, state, command, "guest", "host", 200, "fm.plyr.dev.track");
        try std.testing.expectEqual(Outcome.applied, played.outcome);
        try std.testing.expect(played.state.playing);
        try std.testing.expectEqual(@as(u32, 1), played.state.index);
        try std.testing.expectEqual(@as(u64, 0), played.state.positionMs);
        try std.testing.expectEqual(@as(u64, 2), played.state.occurrence);
    };
}

test "every song a jam takes says who added it, and nobody speaks for another" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const uri = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.dev.track/first";
    const other_uri = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.dev.track/other";
    var encoded: [256]u8 = undefined;
    var other_encoded: [256]u8 = undefined;
    const song: Track = .{ .id = try track_id.encode(&encoded, uri), .uri = uri, .cid = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm", .durationMs = 1000 };
    var other = song;
    other.id = try track_id.encode(&other_encoded, other_uri);
    other.uri = other_uri;
    var hosts = song;
    hosts.key = "did:plc:host/one";
    const state: State = .{ .epoch = "epoch", .revision = 0, .queue = &.{hosts}, .index = 0, .occurrence = 1, .playing = false, .positionMs = 0, .updatedAtMs = 100 };
    const cases = [_]struct { key: ?[]const u8, kept: ?[]const u8 }{
        .{ .key = "did:plc:guest/two", .kept = "did:plc:guest/two" },
        // an app from before records
        .{ .key = null, .kept = "did:plc:guest/unrecorded" },
        .{ .key = "did:plc:host/one", .kept = null },
        .{ .key = "did:plc:host/two", .kept = null },
        .{ .key = "did:plc:guest/", .kept = null },
        .{ .key = "did:plc:guest2/two", .kept = null },
    };
    for (cases) |case| {
        other.key = case.key;
        // that app forgets the keys of the songs it moves, too
        const command: Command = .{ .id = "add", .epoch = "epoch", .expectedRevision = 0, .occurrence = 1, .action = .replaceQueue, .queue = &.{ song, other }, .index = 0 };
        const result = try transition(a, state, command, "did:plc:guest", "did:plc:host", 200, "fm.plyr.dev.track");
        try std.testing.expectEqual(if (case.kept == null) Outcome.invalid else Outcome.applied, result.outcome);
        try std.testing.expectEqualStrings("did:plc:host/one", result.state.queue[0].key.?);
        if (case.kept) |kept| try std.testing.expectEqualStrings(kept, result.state.queue[1].key.?);
        var recorded = state;
        recorded.recordsVersion = 1;
        const strict = try transition(a, recorded, command, "did:plc:guest", "did:plc:host", 200, "fm.plyr.dev.track");
        try std.testing.expectEqual(if (case.kept == null or case.key == null) Outcome.invalid else Outcome.applied, strict.outcome);
    }
}

test "a song added again is its sender's, whichever copy came first" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const one: Track = .{ .id = "1", .uri = "1", .cid = "c", .durationMs = 1 };
    const two: Track = .{ .id = "2", .uri = "2", .cid = "c", .durationMs = 1 };
    var hosts = one;
    hosts.key = "host/unrecorded";
    var guests = one;
    guests.key = "guest/unrecorded";
    const cases = [_]struct { before: []const Track, sent: []const Track, by: ?[]const ?[]const u8 }{
        .{ .before = &.{hosts}, .sent = &.{ one, one }, .by = &.{ "host/unrecorded", "guest/unrecorded" } },
        // the copy that says whose it is goes first
        .{ .before = &.{ hosts, guests }, .sent = &.{ one, hosts }, .by = &.{ "guest/unrecorded", "host/unrecorded" } },
        .{ .before = &.{hosts}, .sent = &.{ one, hosts }, .by = &.{ "guest/unrecorded", "host/unrecorded" } },
        // nobody adds another in the host's name
        .{ .before = &.{hosts}, .sent = &.{ hosts, hosts }, .by = null },
        // a song from before anyone was named stays that way
        .{ .before = &.{one}, .sent = &.{ two, one }, .by = &.{ "guest/unrecorded", null } },
    };
    for (cases) |case| {
        const next = try named(a, case.before, case.sent, "guest", false);
        try std.testing.expectEqual(case.by == null, next == null);
        if (case.by) |by| for (by, next.?) |expected, track| try std.testing.expectEqualDeep(expected, track.key);
    }
    try std.testing.expectEqual(null, try named(a, &.{hosts}, &.{ one, one }, "guest", true));
}

test "queue references require matching canonical IDs and record CIDs" {
    const a = std.testing.allocator;
    const uri = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.dev.track/first";
    var encoded: [256]u8 = undefined;
    var queue = [_]Track{.{ .id = try track_id.encode(&encoded, uri), .uri = uri, .cid = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm", .durationMs = 1000 }};
    try std.testing.expect(try validateQueue(a, &queue, "fm.plyr.dev.track"));
    queue[0].uri = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.dev.track/other";
    try std.testing.expect(!try validateQueue(a, &queue, "fm.plyr.dev.track"));
    queue[0].uri = uri;
    queue[0].cid = "bafy-not-a-cid";
    try std.testing.expect(!try validateQueue(a, &queue, "fm.plyr.dev.track"));
    queue[0].durationMs = 0;
    try std.testing.expect(!try validateQueue(a, &queue, "fm.plyr.dev.track"));
}
