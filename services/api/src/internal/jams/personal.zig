const std = @import("std");
const p = @import("protocol.zig");
const track_id = @import("../identity/track_id.zig");

pub fn validate(a: std.mem.Allocator, state: p.State, collection: []const u8) !bool {
    const personal = state.personal orelse return false;
    if (!p.boundedId(state.epoch) or state.revision > p.max_counter or state.occurrence > p.max_counter or
        state.updatedAtMs < 0 or state.updatedAtMs > p.max_counter or !try p.validateReferences(a, state.queue, collection, true)) return false;
    if (personal.explicitEnd > state.queue.len or (personal.tailKind == null and personal.explicitEnd != state.queue.len)) return false;
    if (personal.label) |label| if (label.len > 200 or !std.unicode.utf8ValidateSlice(label)) return false;
    if (personal.cursor) |cursor| if (cursor.len > 4096) return false;
    if (personal.output) |output| {
        if (!p.boundedId(output.clientId) or !p.boundedId(output.connectionId)) return false;
    } else if (state.playing) return false;
    if (personal.listen) |listen| if (!p.validListen(listen)) return false;
    if (personal.devices.len > p.max_devices) return false;
    for (personal.devices, 0..) |device, index| {
        if (!p.boundedId(device.clientId) or !p.boundedId(device.connectionId) or !p.deviceLabel(device.label)) return false;
        for (personal.devices[0..index]) |previous| if (std.mem.eql(u8, previous.clientId, device.clientId)) return false;
    }
    for (state.queue, 0..) |entry, index| {
        if (!p.boundedId(entry.key orelse return false)) return false;
        for (state.queue[0..index]) |previous| if (std.mem.eql(u8, previous.key.?, entry.key.?)) return false;
    }
    if (state.queue.len == 0) return state.index == 0 and !state.playing and state.positionMs == 0;
    return state.index < state.queue.len and state.positionMs <= duration(state.queue[state.index]);
}

pub fn duration(track: p.Track) u64 {
    return if (track.durationMs == 0) p.max_position_ms else track.durationMs;
}

pub fn position(state: p.State, now: i64) u64 {
    if (state.queue.len == 0) return 0;
    const elapsed: u64 = if (state.playing and now > state.updatedAtMs) @intCast(now - state.updatedAtMs) else 0;
    const at = state.positionMs +| elapsed;
    const limit = duration(state.queue[state.index]);
    if (state.personal.?.repeat == .one and state.playing and state.queue[state.index].durationMs > 0) return at % limit;
    return @min(limit, at);
}

pub fn canRebase(action: p.Action) bool {
    return switch (action) {
        .enqueue, .removeEntry, .removeEntries, .restoreEntries, .moveEntry, .playContext, .selectTrack, .setRepeat, .setContinuation, .connected, .disconnected => true,
        else => false,
    };
}

pub fn transition(a: std.mem.Allocator, state: p.State, command: p.Command, client: p.Client, now: i64, collection: []const u8) !p.Result {
    const old = state.personal orelse return .{ .outcome = .invalid, .state = state };
    if (!p.boundedId(client.id) or !p.boundedId(client.connection) or !p.boundedId(command.id) or
        !p.boundedId(command.epoch) or command.expectedRevision > state.revision or now < state.updatedAtMs)
        return .{ .outcome = .invalid, .state = state };
    if (!std.mem.eql(u8, state.epoch, command.epoch) or (!canRebase(command.action) and command.occurrence != state.occurrence))
        return .{ .outcome = .conflict, .state = state };
    if (state.revision >= p.max_counter or state.occurrence >= p.max_counter) return .{ .outcome = .conflict, .state = state };
    if ((command.action == .enqueue or command.action == .appendContinuation or command.action == .restoreEntries) and state.index > 0) {
        const wanted = if (command.action == .enqueue) 1 else @min(p.max_tracks, if (command.queue) |queue| queue.len else 0);
        const drop = @min(state.index, state.queue.len + wanted -| p.max_tracks);
        if (drop > 0) {
            var compacted = state;
            compacted.queue = state.queue[drop..];
            compacted.index -= @intCast(drop);
            compacted.personal.?.explicitEnd -|= @intCast(drop);
            return transition(a, compacted, command, client, now, collection);
        }
    }
    var next = state;
    next.revision += 1;
    next.positionMs = position(state, now);
    next.updatedAtMs = now;
    var personal = old;
    // a device taking over gets the time heard since the last report, too
    if (state.playing) if (old.listen) |listen| {
        const since: u64 = @intCast(@min(now - state.updatedAtMs, p.report_interval_ms));
        personal.listen.?.heardMs = @min(p.max_position_ms, listen.heardMs +| since);
    };
    const controls = command.action == .play or command.action == .pause or command.action == .seek or command.action == .transfer;
    // the device already making sound, when it is still connected: remote controls act on it
    const live_output = if (old.disconnected) null else old.output;
    const remote = command.moveOutput == false and live_output != null;
    if (controls and !sameOptional(command.expectedOutput, if (old.output) |output| output.connectionId else null))
        return .{ .outcome = .conflict, .state = state };
    switch (command.action) {
        .connected, .disconnected => {
            if (!client.internal) return .{ .outcome = .forbidden, .state = state };
            var changed = false;
            if (command.action == .connected) {
                if (try withDevice(a, old.devices, client)) |devices| {
                    personal.devices = devices;
                    changed = true;
                }
            } else if (try withoutDevice(a, old.devices, client)) |devices| {
                personal.devices = devices;
                changed = true;
            }
            if (old.output) |output| if (std.mem.eql(u8, output.clientId, client.id)) {
                const same_connection = std.mem.eql(u8, output.connectionId, client.connection);
                if (command.action == .connected and !same_connection) {
                    personal.output = .{ .clientId = client.id, .connectionId = client.connection };
                    if (old.disconnected and client.resumePlaying) next.playing = true;
                    personal.disconnected = false;
                    changed = true;
                } else if (command.action == .disconnected and same_connection) {
                    next.playing = false;
                    personal.disconnected = true;
                    changed = true;
                }
            };
            if (!changed) return .{ .outcome = .noop, .state = state };
        },
        .play, .pause, .seek, .progress, .advance => {
            if (state.queue.len == 0) return .{ .outcome = .invalid, .state = state };
            // a skip pressed on another device is allowed; the track ending only counts from the device playing it
            const remote_skip = command.action == .advance and remote;
            if ((command.action == .progress or command.action == .advance) and !owns(old, client) and !remote_skip) return .{ .outcome = .forbidden, .state = state };
            switch (command.action) {
                .play => {
                    if (state.playing and (remote or owns(old, client))) return .{ .outcome = .noop, .state = state };
                    if (!remote) personal.output = .{ .clientId = client.id, .connectionId = client.connection };
                    personal.disconnected = false;
                    next.playing = true;
                    if (next.positionMs >= duration(state.queue[state.index])) {
                        next.positionMs = 0;
                        next.occurrence += 1;
                    }
                },
                .pause => {
                    if (!state.playing and !old.disconnected) return .{ .outcome = .noop, .state = state };
                    next.playing = false;
                    personal.disconnected = false;
                },
                .seek, .progress => {
                    const at = command.positionMs orelse return .{ .outcome = .invalid, .state = state };
                    if (command.action == .progress) if (command.entry) |entry| {
                        const current = state.queue[state.index];
                        if (entry.durationMs == 0 or entry.durationMs > p.max_position_ms or !sameOptional(entry.key, current.key) or
                            // by uri: a queue saved before short ids still holds the long id,
                            // and an artist's edit changes the cid, not the track
                            !std.mem.eql(u8, entry.uri, current.uri))
                            return .{ .outcome = .invalid, .state = state };
                        const tracks = try a.dupe(p.Track, state.queue);
                        tracks[state.index].durationMs = entry.durationMs;
                        next.queue = tracks;
                    };
                    next.positionMs = @min(at, duration(next.queue[state.index]));
                    if (command.action == .progress) if (command.listen) |listen| if (p.validListen(listen)) {
                        personal.listen = listen;
                    };
                },
                .advance => {
                    if (state.index + 1 < state.queue.len or old.repeat == .all) {
                        // the track it moves to starts at its own beginning, playing or not
                        next.index = if (state.index + 1 < state.queue.len) state.index + 1 else 0;
                        next.positionMs = 0;
                        next.occurrence += 1;
                    } else {
                        next.playing = false;
                        next.positionMs = duration(state.queue[state.index]);
                    }
                },
                else => unreachable,
            }
        },
        .enqueue => {
            const entry = command.entry orelse return .{ .outcome = .invalid, .state = state };
            if (entry.key == null) return .{ .outcome = .invalid, .state = state };
            if (find(state.queue, entry.key.?)) |_| return .{ .outcome = .noop, .state = state };
            const boundary = explicitEnd(state);
            next.queue = try insert(a, state.queue, boundary, entry);
            personal.explicitEnd = @intCast(boundary + 1);
        },
        .removeEntry => {
            const at = find(state.queue, command.entryKey orelse return .{ .outcome = .invalid, .state = state }) orelse return .{ .outcome = .noop, .state = state };
            if (at <= state.index) return .{ .outcome = .forbidden, .state = state };
            next.queue = try remove(a, state.queue, at);
            personal.explicitEnd = @intCast(explicitEnd(state) - @intFromBool(at < explicitEnd(state)));
        },
        .removeEntries => {
            const keys = command.entryKeys orelse return .{ .outcome = .invalid, .state = state };
            if (keys.len > p.max_tracks) return .{ .outcome = .invalid, .state = state };
            const boundary = explicitEnd(state);
            var entries: std.ArrayList(p.Track) = .empty;
            var end = boundary;
            for (state.queue, 0..) |entry, at| {
                // what has started playing since stays
                if (at > state.index and contains(keys, entry.key.?)) end -= @intFromBool(at < boundary) else try entries.append(a, entry);
            }
            if (entries.items.len == state.queue.len) return .{ .outcome = .noop, .state = state };
            next.queue = try entries.toOwnedSlice(a);
            personal.explicitEnd = @intCast(end);
            if (end == next.queue.len) {
                personal.tailKind = null;
                personal.label = null;
                personal.cursor = null;
            }
        },
        .restoreEntries => {
            const wanted = command.queue orelse return .{ .outcome = .invalid, .state = state };
            if (command.from) |from| if (!p.validSource(from)) return .{ .outcome = .invalid, .state = state };
            if (command.tail == true and command.from == null) return .{ .outcome = .invalid, .state = state };
            const boundary = explicitEnd(state);
            // the list goes back where it was unless another one has started since: then it waits with the picks
            const as_tail = command.tail == true and !(old.tailKind == .collection and boundary < state.queue.len);
            // suggestions only filled in for the list
            const kept = if (as_tail) state.queue[0..boundary] else state.queue;
            const at = if (as_tail) boundary else if (command.beforeKey) |before|
                if (find(state.queue, before)) |found| @min(@max(found, @min(state.index + 1, state.queue.len)), boundary) else boundary
            else
                boundary;
            var entries: std.ArrayList(p.Track) = .empty;
            try entries.appendSlice(a, kept[0..at]);
            for (wanted) |entry| {
                if (find(kept, entry.key orelse return .{ .outcome = .invalid, .state = state }) != null) continue;
                if (kept.len + entries.items.len - at >= p.max_tracks) break;
                var restored = entry;
                restored.from = if (as_tail) null else command.from;
                try entries.append(a, restored);
            }
            const added = entries.items.len - at;
            if (added == 0) return .{ .outcome = .noop, .state = state };
            try entries.appendSlice(a, kept[at..]);
            next.queue = try entries.toOwnedSlice(a);
            personal.explicitEnd = @intCast(if (as_tail) boundary else boundary + added);
            if (as_tail) {
                personal.tailKind = .collection;
                personal.label = command.from.?.label;
                personal.cursor = null;
            }
        },
        .moveEntry => {
            const from = find(state.queue, command.entryKey orelse return .{ .outcome = .invalid, .state = state }) orelse return .{ .outcome = .noop, .state = state };
            if (from <= state.index) return .{ .outcome = .forbidden, .state = state };
            const boundary = explicitEnd(state);
            var to = if (command.beforeKey) |before| find(state.queue, before) orelse state.queue.len else state.queue.len;
            if (to <= state.index) return .{ .outcome = .forbidden, .state = state };
            if (from < to) to -= 1;
            if (from < boundary) to = @min(to, boundary - 1);
            if (from == to) return .{ .outcome = .noop, .state = state };
            const rest = try remove(a, state.queue, from);
            var moved = state.queue[from];
            // away from what it was queued with, a track is a pick of its own
            const near = (to > state.index + 1 and sameSource(rest[to - 1].from, moved.from)) or (to < rest.len and sameSource(rest[to].from, moved.from));
            if (!near) moved.from = null;
            next.queue = try insert(a, rest, to, moved);
            personal.explicitEnd = @intCast(boundary + @intFromBool(from >= boundary and to <= boundary));
        },
        .playContext => {
            const queue = command.queue orelse return .{ .outcome = .invalid, .state = state };
            const at = command.index orelse 0;
            if (at >= queue.len) return .{ .outcome = .invalid, .state = state };
            var entries: std.ArrayList(p.Track) = .empty;
            try entries.append(a, queue[at]);
            try entries.appendSlice(a, state.queue[@min(state.index + 1, state.queue.len)..explicitEnd(state)]);
            personal.explicitEnd = @intCast(entries.items.len);
            if (command.label) |_| for (queue[at + 1 ..]) |entry| {
                var duplicate = false;
                for (entries.items[1..personal.explicitEnd]) |pick| if (std.mem.eql(u8, pick.uri, entry.uri)) {
                    duplicate = true;
                    break;
                };
                if (!duplicate and entries.items.len < p.max_tracks) try entries.append(a, entry);
            };
            next.queue = try entries.toOwnedSlice(a);
            next.index = 0;
            next.positionMs = command.positionMs orelse 0;
            next.playing = command.playing orelse true;
            next.occurrence += 1;
            personal.output = .{ .clientId = client.id, .connectionId = client.connection };
            personal.disconnected = false;
            personal.tailKind = if (next.queue.len > personal.explicitEnd) .collection else null;
            personal.label = if (personal.tailKind != null) command.label else null;
            personal.cursor = null;
        },
        .selectTrack => {
            const at = find(state.queue, command.entryKey orelse return .{ .outcome = .invalid, .state = state }) orelse return .{ .outcome = .invalid, .state = state };
            next.index = @intCast(at);
            if (next.index != state.index) {
                next.positionMs = 0;
                next.occurrence += 1;
            }
            next.playing = command.playing orelse true;
            if (!remote) personal.output = .{ .clientId = client.id, .connectionId = client.connection };
            personal.disconnected = false;
        },
        .transfer => {
            if (state.queue.len == 0) return .{ .outcome = .invalid, .state = state };
            const target = command.target orelse client.id;
            const connection = if (std.mem.eql(u8, target, client.id)) client.connection else for (old.devices) |device| {
                if (std.mem.eql(u8, device.clientId, target)) break device.connectionId;
            } else return .{ .outcome = .invalid, .state = state };
            const playing = command.playing orelse state.playing;
            if (live_output) |output| if (std.mem.eql(u8, output.connectionId, connection) and playing == state.playing)
                return .{ .outcome = .noop, .state = state };
            personal.output = .{ .clientId = target, .connectionId = connection };
            personal.disconnected = false;
            next.playing = playing;
        },
        .clearPicks => {
            if (command.expectedRevision != state.revision) return .{ .outcome = .conflict, .state = state };
            const from = @min(state.index + 1, state.queue.len);
            const entries = try a.dupe(p.Track, state.queue);
            const boundary = explicitEnd(state);
            const kept = state.queue[boundary..];
            @memmove(entries[from..][0..kept.len], kept);
            next.queue = entries[0 .. from + kept.len];
            personal.explicitEnd = @intCast(from);
        },
        .setRepeat => personal.repeat = command.repeat orelse return .{ .outcome = .invalid, .state = state },
        .setContinuation => {
            personal.keepPlaying = command.keepPlaying orelse return .{ .outcome = .invalid, .state = state };
            if (!personal.keepPlaying and old.tailKind == .generated) {
                next.queue = state.queue[0..explicitEnd(state)];
                personal.tailKind = null;
                personal.label = null;
            }
        },
        .appendContinuation => {
            if (!owns(old, client)) return .{ .outcome = .forbidden, .state = state };
            if (!old.keepPlaying or (old.tailKind == .collection and state.index + 1 < state.queue.len)) return .{ .outcome = .noop, .state = state };
            var entries: std.ArrayList(p.Track) = .empty;
            try entries.appendSlice(a, state.queue);
            for (command.queue orelse return .{ .outcome = .invalid, .state = state }) |entry| {
                var duplicate = false;
                for (entries.items) |previous| if (std.mem.eql(u8, previous.uri, entry.uri)) {
                    duplicate = true;
                    break;
                };
                if (!duplicate and entries.items.len < p.max_tracks) try entries.append(a, entry);
            }
            next.queue = try entries.toOwnedSlice(a);
            personal.explicitEnd = @intCast(explicitEnd(state));
            personal.tailKind = .generated;
            personal.label = "keep playing";
            personal.cursor = command.cursor;
        },
        .shufflePicks => {
            if (command.expectedRevision != state.revision) return .{ .outcome = .conflict, .state = state };
            const order = command.queue orelse return .{ .outcome = .invalid, .state = state };
            const from = @min(state.index + 1, state.queue.len);
            const boundary = explicitEnd(state);
            const picks = boundary - from;
            // Older apps send the picks alone. The rest of an album or playlist may follow them; suggestions never do.
            const whole = old.tailKind == .collection and order.len == state.queue.len - from;
            if (order.len != picks and !whole) return .{ .outcome = .invalid, .state = state };
            const entries = try a.dupe(p.Track, state.queue);
            for (order, 0..) |entry, offset| {
                const at = find(state.queue, entry.key orelse return .{ .outcome = .invalid, .state = state }) orelse return .{ .outcome = .invalid, .state = state };
                if (at < from or (at < boundary) != (offset < picks)) return .{ .outcome = .invalid, .state = state };
                entries[from + offset] = state.queue[at];
            }
            // apps that don't know what the picks came from shuffle them all together: mixed up, they are simply picks
            if (runs(entries[from..boundary]) > runs(state.queue[from..boundary])) for (entries[from..boundary]) |*entry| {
                entry.from = null;
            };
            next.queue = entries;
        },
        .replaceQueue => return .{ .outcome = .invalid, .state = state },
    }
    if (next.occurrence != state.occurrence) personal.listen = null;
    next.personal = personal;
    if (!try validate(a, next, collection)) return .{ .outcome = .invalid, .state = state };
    return .{ .outcome = .applied, .state = next };
}

fn explicitEnd(state: p.State) usize {
    return @min(state.queue.len, @max(@min(state.index + 1, state.queue.len), state.personal.?.explicitEnd));
}
/// The devices with this client named at its new connection, or null when the list already says so.
fn withDevice(a: std.mem.Allocator, devices: []const p.Device, client: p.Client) !?[]const p.Device {
    const label = if (p.deviceLabel(client.label)) client.label else "";
    var kept: std.ArrayList(p.Device) = .empty;
    for (devices) |device| {
        if (!std.mem.eql(u8, device.clientId, client.id)) {
            try kept.append(a, device);
            continue;
        }
        if (std.mem.eql(u8, device.connectionId, client.connection) and std.mem.eql(u8, device.label, label)) return null;
    }
    // the oldest open client gives way once the list is full
    const start = (kept.items.len + 1) -| p.max_devices;
    try kept.append(a, .{ .clientId = client.id, .connectionId = client.connection, .label = label });
    return kept.items[start..];
}
/// The devices without this connection, or null when it isn't listed (a newer connection of the same client stays).
fn withoutDevice(a: std.mem.Allocator, devices: []const p.Device, client: p.Client) !?[]const p.Device {
    for (devices, 0..) |device, at| if (std.mem.eql(u8, device.connectionId, client.connection)) {
        const kept = try a.alloc(p.Device, devices.len - 1);
        @memcpy(kept[0..at], devices[0..at]);
        @memcpy(kept[at..], devices[at + 1 ..]);
        return kept;
    };
    return null;
}
fn owns(personal: p.Personal, client: p.Client) bool {
    const output = personal.output orelse return false;
    return std.mem.eql(u8, output.clientId, client.id) and std.mem.eql(u8, output.connectionId, client.connection);
}
fn sameOptional(left: ?[]const u8, right: ?[]const u8) bool {
    return if (left) |value| if (right) |other| std.mem.eql(u8, value, other) else false else right == null;
}
fn find(queue: []const p.Track, key_value: []const u8) ?usize {
    for (queue, 0..) |entry, at| if (entry.key) |entry_key| if (std.mem.eql(u8, entry_key, key_value)) return at;
    return null;
}
fn contains(keys: []const []const u8, wanted: []const u8) bool {
    for (keys) |value| if (std.mem.eql(u8, value, wanted)) return true;
    return false;
}
fn sameSource(left: ?p.Source, right: ?p.Source) bool {
    return sameOptional(if (left) |source| source.id else null, if (right) |source| source.id else null);
}
/// How many stretches of tracks from one source, side by side, these make.
fn runs(entries: []const p.Track) usize {
    var count: usize = 0;
    for (entries, 0..) |entry, at| count += @intFromBool(at == 0 or !sameSource(entries[at - 1].from, entry.from));
    return count;
}
fn insert(a: std.mem.Allocator, queue: []const p.Track, at: usize, entry: p.Track) ![]const p.Track {
    const result = try a.alloc(p.Track, queue.len + 1);
    @memcpy(result[0..at], queue[0..at]);
    result[at] = entry;
    @memcpy(result[at + 1 ..], queue[at..]);
    return result;
}
fn remove(a: std.mem.Allocator, queue: []const p.Track, at: usize) ![]const p.Track {
    const result = try a.alloc(p.Track, queue.len - 1);
    @memcpy(result[0..at], queue[0..at]);
    @memcpy(result[at..], queue[at + 1 ..]);
    return result;
}

const test_collection = "fm.plyr.dev.track";
const test_client: p.Client = .{ .id = "device-a", .connection = "socket-a" };

fn testTrack(a: std.mem.Allocator, entry_key: []const u8, record_key: []const u8) !p.Track {
    const uri = try a.print("at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/{s}/{s}", .{ test_collection, record_key });
    var buffer: [2048]u8 = undefined;
    return .{ .id = try a.dupe(u8, try track_id.encode(&buffer, uri)), .uri = uri, .cid = "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm", .durationMs = 60_000, .key = entry_key };
}
fn testState(a: std.mem.Allocator) !p.State {
    const queue = try a.alloc(p.Track, 2);
    queue[0] = try testTrack(a, "current", "current");
    queue[1] = try testTrack(a, "tail", "tail");
    return .{ .epoch = "epoch", .revision = 0, .queue = queue, .index = 0, .occurrence = 1, .playing = true, .positionMs = 0, .updatedAtMs = 100, .personal = .{ .explicitEnd = 1, .tailKind = .collection, .label = "Album", .output = .{ .clientId = test_client.id, .connectionId = test_client.connection } } };
}
fn testCommand(state: p.State, action: p.Action) p.Command {
    return .{ .id = "command", .epoch = state.epoch, .expectedRevision = state.revision, .occurrence = state.occurrence, .action = action, .expectedOutput = if (state.personal.?.output) |output| output.connectionId else null };
}

test "concurrent queue additions preserve both intents and occurrence identity" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const state = try testState(a);
    var first = testCommand(state, .enqueue);
    first.entry = try testTrack(a, "pick-a", "same-song");
    var second = testCommand(state, .enqueue);
    second.entry = try testTrack(a, "pick-b", "same-song");
    const left = try transition(a, state, first, test_client, 200, test_collection);
    const right = try transition(a, left.state, second, .{ .id = "device-b", .connection = "socket-b" }, 200, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, right.outcome);
    try std.testing.expectEqual(@as(usize, 4), right.state.queue.len);
    try std.testing.expectEqualStrings("pick-a", right.state.queue[1].key.?);
    try std.testing.expectEqualStrings("pick-b", right.state.queue[2].key.?);
    try std.testing.expectEqual(@as(u32, 3), right.state.personal.?.explicitEnd);
    try std.testing.expectEqual(p.Outcome.noop, (try transition(a, right.state, first, test_client, 300, test_collection)).outcome);
}

test "context switches preserve remote explicit picks and repeated collection tracks" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const initial = try testState(a);
    var add = testCommand(initial, .enqueue);
    add.entry = try testTrack(a, "pick", "pick");
    const state = (try transition(a, initial, add, test_client, 150, test_collection)).state;
    const context = try a.alloc(p.Track, 3);
    context[0] = try testTrack(a, "new", "new");
    context[1] = try testTrack(a, "repeat-1", "repeated");
    context[2] = try testTrack(a, "repeat-2", "new");
    var command = testCommand(initial, .playContext);
    command.queue = context;
    command.label = "New album";
    const changed = try transition(a, state, command, test_client, 200, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, changed.outcome);
    try std.testing.expectEqual(@as(usize, 4), changed.state.queue.len);
    try std.testing.expectEqualStrings("pick", changed.state.queue[1].key.?);
    try std.testing.expectEqualStrings("repeat-2", changed.state.queue[3].key.?);
    try std.testing.expectEqual(@as(u32, 2), changed.state.personal.?.explicitEnd);
}

test "output transfer fences late controls and old connection close without autoplaying a paused session" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const initial = try testState(a);
    const other: p.Client = .{ .id = "device-b", .connection = "socket-b" };
    var state = (try transition(a, initial, testCommand(initial, .play), other, 200, test_collection)).state;
    try std.testing.expectEqualStrings("device-b", state.personal.?.output.?.clientId);
    try std.testing.expectEqual(p.Outcome.conflict, (try transition(a, state, testCommand(initial, .pause), test_client, 210, test_collection)).outcome);
    var progress = testCommand(state, .progress);
    progress.positionMs = 900;
    try std.testing.expectEqual(p.Outcome.forbidden, (try transition(a, state, progress, test_client, 220, test_collection)).outcome);
    var old_close = test_client;
    old_close.internal = true;
    try std.testing.expectEqual(p.Outcome.noop, (try transition(a, state, testCommand(state, .disconnected), old_close, 230, test_collection)).outcome);
    var reconnect = other;
    reconnect.internal = true;
    reconnect.connection = "socket-b2";
    reconnect.resumePlaying = true;
    state = (try transition(a, state, testCommand(state, .connected), reconnect, 240, test_collection)).state;
    var previous = other;
    previous.internal = true;
    try std.testing.expectEqual(p.Outcome.noop, (try transition(a, state, testCommand(state, .disconnected), previous, 250, test_collection)).outcome);
    state = (try transition(a, state, testCommand(state, .disconnected), reconnect, 260, test_collection)).state;
    try std.testing.expect(!state.playing);
    state = (try transition(a, state, testCommand(state, .pause), other, 270, test_collection)).state;
    reconnect.connection = "socket-b3";
    state = (try transition(a, state, testCommand(state, .connected), reconnect, 280, test_collection)).state;
    try std.testing.expect(!state.playing);
    try std.testing.expectEqual(p.Outcome.forbidden, (try transition(a, state, testCommand(state, .connected), other, 290, test_collection)).outcome);
}

test "advancing repeated records creates a new occurrence exactly once" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    const queue = try a.alloc(p.Track, 2);
    queue[0] = try testTrack(a, "first", "same");
    queue[1] = try testTrack(a, "second", "same");
    state.queue = queue;
    state.personal.?.explicitEnd = 2;
    state.personal.?.tailKind = null;
    const command = testCommand(state, .advance);
    const next = try transition(a, state, command, test_client, 200, test_collection);
    try std.testing.expectEqual(@as(u64, 2), next.state.occurrence);
    try std.testing.expectEqualStrings("second", next.state.queue[next.state.index].key.?);
    try std.testing.expectEqual(p.Outcome.conflict, (try transition(a, next.state, command, test_client, 210, test_collection)).outcome);
}

test "skipping while paused starts the next track at its beginning" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    state.queue = try a.dupe(p.Track, &.{ try testTrack(a, "first", "same"), try testTrack(a, "second", "same") });
    state.personal.?.explicitEnd = 2;
    state.personal.?.tailKind = null;
    state.playing = false;
    state.positionMs = 90;
    const next = try transition(a, state, testCommand(state, .advance), test_client, 200, test_collection);
    try std.testing.expectEqual(@as(usize, 1), next.state.index);
    try std.testing.expectEqual(@as(u64, 0), next.state.positionMs);
    try std.testing.expectEqual(state.occurrence + 1, next.state.occurrence);
    try std.testing.expect(!next.state.playing);
}

test "continuation drops old history instead of stalling at the queue bound" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    const queue = try a.alloc(p.Track, p.max_tracks);
    for (queue, 0..) |*entry, index| entry.* = try testTrack(a, try a.print("key-{d}", .{index}), "same");
    state.queue = queue;
    state.index = p.max_tracks - 1;
    state.personal.?.explicitEnd = p.max_tracks;
    state.personal.?.tailKind = null;
    state.personal.?.keepPlaying = true;
    var command = testCommand(state, .appendContinuation);
    const fresh = try a.alloc(p.Track, 5);
    for (fresh, 0..) |*entry, index| entry.* = try testTrack(a, try a.print("new-{d}", .{index}), try a.print("new-{d}", .{index}));
    command.queue = fresh;
    const next = try transition(a, state, command, test_client, 200, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, next.outcome);
    try std.testing.expectEqual(@as(usize, p.max_tracks), next.state.queue.len);
    try std.testing.expectEqualStrings("key-199", next.state.queue[next.state.index].key.?);
    try std.testing.expectEqual(@as(u32, 195), next.state.personal.?.explicitEnd);
}

test "observed personal media duration bounds completion and explicit replay" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var initial = try testState(a);
    var track = initial.queue[0];
    track.durationMs = 0;
    initial.queue = try a.dupe(p.Track, &.{track});
    initial.playing = false;
    initial.personal = .{ .explicitEnd = 1 };
    var state = (try transition(a, initial, testCommand(initial, .play), test_client, 200, test_collection)).state;
    var progress = testCommand(state, .progress);
    var observed = track;
    observed.durationMs = 500;
    progress.entry = observed;
    progress.positionMs = 500;
    state = (try transition(a, state, progress, test_client, 300, test_collection)).state;
    try std.testing.expectEqual(@as(u64, 500), state.queue[0].durationMs);
    var stale = progress;
    stale.entry.?.key = "another-entry";
    try std.testing.expectEqual(p.Outcome.invalid, (try transition(a, state, stale, test_client, 310, test_collection)).outcome);
    state = (try transition(a, state, testCommand(state, .advance), test_client, 400, test_collection)).state;
    try std.testing.expect(!state.playing);
    try std.testing.expectEqual(@as(u64, 500), state.positionMs);
    const occurrence = state.occurrence;
    state = (try transition(a, state, testCommand(state, .play), test_client, 500, test_collection)).state;
    try std.testing.expectEqual(occurrence + 1, state.occurrence);
    try std.testing.expectEqual(@as(u64, 0), state.positionMs);
}

test "personal repeat and continuation settings survive concurrent track transitions" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const initial = try testState(a);
    var change = testCommand(initial, .playContext);
    change.queue = initial.queue;
    change.label = "Album";
    var state = (try transition(a, initial, change, test_client, 200, test_collection)).state;
    try std.testing.expect(state.occurrence > initial.occurrence);
    var setting = testCommand(initial, .setRepeat);
    setting.repeat = .all;
    var result = try transition(a, state, setting, test_client, 210, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, result.outcome);
    try std.testing.expectEqual(p.Repeat.all, result.state.personal.?.repeat);
    state = result.state;
    setting = testCommand(initial, .setContinuation);
    setting.keepPlaying = true;
    result = try transition(a, state, setting, test_client, 220, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, result.outcome);
    try std.testing.expect(result.state.personal.?.keepPlaying);
}

test "shuffle orders picks and the rest of an album each among themselves" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    const tracks = try a.alloc(p.Track, 5);
    for (tracks, [_][]const u8{ "current", "pick-a", "pick-b", "tail-a", "tail-b" }) |*track, name| track.* = try testTrack(a, name, name);
    state.queue = tracks;
    state.personal.?.explicitEnd = 3;
    var command = testCommand(state, .shufflePicks);
    command.queue = &.{ tracks[2], tracks[1], tracks[4], tracks[3] };
    const whole = try transition(a, state, command, test_client, 200, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, whole.outcome);
    for (whole.state.queue, [_][]const u8{ "current", "pick-b", "pick-a", "tail-b", "tail-a" }) |track, name| try std.testing.expectEqualStrings(name, track.key.?);
    try std.testing.expectEqual(@as(u32, 3), whole.state.personal.?.explicitEnd);
    // the picks alone, as older apps send them
    command.queue = &.{ tracks[2], tracks[1] };
    const picks = try transition(a, state, command, test_client, 200, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, picks.outcome);
    try std.testing.expectEqualStrings("tail-a", picks.state.queue[3].key.?);
    // a pick can't move behind the album, a track can't be named twice, and suggestions keep their order
    command.queue = &.{ tracks[1], tracks[3], tracks[2], tracks[4] };
    try std.testing.expectEqual(p.Outcome.invalid, (try transition(a, state, command, test_client, 200, test_collection)).outcome);
    command.queue = &.{ tracks[1], tracks[2], tracks[3], tracks[3] };
    try std.testing.expectEqual(p.Outcome.invalid, (try transition(a, state, command, test_client, 200, test_collection)).outcome);
    state.personal.?.tailKind = .generated;
    command.queue = &.{ tracks[2], tracks[1], tracks[4], tracks[3] };
    try std.testing.expectEqual(p.Outcome.invalid, (try transition(a, state, command, test_client, 200, test_collection)).outcome);
}

test "dragging the first tail boundary promotes a pick when no explicit future picks exist" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    const tracks = try a.alloc(p.Track, 3);
    tracks[0] = try testTrack(a, "current", "current");
    tracks[1] = try testTrack(a, "tail-a", "tail-a");
    tracks[2] = try testTrack(a, "tail-b", "tail-b");
    state.queue = tracks;
    var command = testCommand(state, .moveEntry);
    command.entryKey = "tail-b";
    command.beforeKey = "tail-a";
    const result = try transition(a, state, command, test_client, 200, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, result.outcome);
    try std.testing.expectEqualStrings("tail-b", result.state.queue[1].key.?);
    try std.testing.expectEqual(@as(u32, 2), result.state.personal.?.explicitEnd);
}

test "a queue saved with a long track id accepts progress from a client holding the short id" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    const saved: p.Track = .{ .id = "trk_YXQ6Ly9kaWQ6cGxjOmFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYS9mbS5wbHlyLnRyYWNrLzNrMg", .uri = "at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/fm.plyr.track/3k2", .cid = state.queue[0].cid, .durationMs = 60_000, .key = "current" };
    state.queue = try a.dupe(p.Track, &.{saved});
    state.personal = .{ .explicitEnd = 1, .output = state.personal.?.output };
    var progress = testCommand(state, .progress);
    progress.entry = saved;
    progress.entry.?.id = "trk_aaaaaaaaaaaaaaaaaaaaaaaa.3k2";
    progress.positionMs = 400;
    try std.testing.expectEqual(p.Outcome.applied, (try transition(a, state, progress, test_client, 300, "fm.plyr.track")).outcome);
}

test "open clients are listed by name while connected and never twice" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    var phone: p.Client = .{ .id = "device-b", .connection = "socket-b", .internal = true, .label = "iPhone" };
    var laptop = test_client;
    laptop.internal = true;
    laptop.label = "Mac \u{b7} Chrome";
    state = (try transition(a, state, testCommand(state, .connected), laptop, 110, test_collection)).state;
    state = (try transition(a, state, testCommand(state, .connected), phone, 120, test_collection)).state;
    try std.testing.expectEqual(@as(usize, 2), state.personal.?.devices.len);
    try std.testing.expectEqualStrings("iPhone", state.personal.?.devices[1].label);
    try std.testing.expectEqual(p.Outcome.noop, (try transition(a, state, testCommand(state, .connected), phone, 130, test_collection)).outcome);
    phone.connection = "socket-b2";
    state = (try transition(a, state, testCommand(state, .connected), phone, 140, test_collection)).state;
    try std.testing.expectEqual(@as(usize, 2), state.personal.?.devices.len);
    try std.testing.expectEqualStrings("socket-b2", state.personal.?.devices[1].connectionId);
    var stale = phone;
    stale.connection = "socket-b";
    try std.testing.expectEqual(p.Outcome.noop, (try transition(a, state, testCommand(state, .disconnected), stale, 150, test_collection)).outcome);
    state = (try transition(a, state, testCommand(state, .disconnected), phone, 160, test_collection)).state;
    try std.testing.expectEqual(@as(usize, 1), state.personal.?.devices.len);
    try std.testing.expect(state.playing);
    var odd = phone;
    odd.label = "bad\nname";
    state = (try transition(a, state, testCommand(state, .connected), odd, 170, test_collection)).state;
    try std.testing.expectEqualStrings("", state.personal.?.devices[1].label);
    for (0..p.max_devices) |at| {
        var tab: p.Client = .{ .id = try a.print("tab-{d}", .{at}), .connection = try a.print("socket-tab-{d}", .{at}), .internal = true };
        tab.label = "tab";
        state = (try transition(a, state, testCommand(state, .connected), tab, @intCast(200 + at), test_collection)).state;
    }
    try std.testing.expectEqual(@as(usize, p.max_devices), state.personal.?.devices.len);
    try std.testing.expectEqualStrings("socket-tab-7", state.personal.?.devices[p.max_devices - 1].connectionId);
    try std.testing.expect(try validate(a, state, test_collection));
}

test "remote controls act on the device playing and leave the sound there" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const initial = try testState(a);
    const phone: p.Client = .{ .id = "device-b", .connection = "socket-b" };
    var pause = testCommand(initial, .pause);
    pause.moveOutput = false;
    var state = (try transition(a, initial, pause, phone, 200, test_collection)).state;
    try std.testing.expect(!state.playing);
    var play = testCommand(state, .play);
    play.moveOutput = false;
    state = (try transition(a, state, play, phone, 210, test_collection)).state;
    try std.testing.expect(state.playing);
    try std.testing.expectEqualStrings(test_client.id, state.personal.?.output.?.clientId);
    var skip = testCommand(state, .advance);
    try std.testing.expectEqual(p.Outcome.forbidden, (try transition(a, state, skip, phone, 220, test_collection)).outcome);
    skip.moveOutput = false;
    const skipped = (try transition(a, state, skip, phone, 220, test_collection)).state;
    try std.testing.expectEqual(@as(u32, 1), skipped.index);
    try std.testing.expectEqualStrings(test_client.id, skipped.personal.?.output.?.clientId);
    var pick = testCommand(state, .selectTrack);
    pick.entryKey = "tail";
    pick.moveOutput = false;
    try std.testing.expectEqualStrings(test_client.id, (try transition(a, state, pick, phone, 230, test_collection)).state.personal.?.output.?.clientId);
    pick.moveOutput = null;
    try std.testing.expectEqualStrings("device-b", (try transition(a, state, pick, phone, 230, test_collection)).state.personal.?.output.?.clientId);
}

test "remote play with nobody connected plays where it was pressed" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    var gone = test_client;
    gone.internal = true;
    state = (try transition(a, state, testCommand(state, .disconnected), gone, 200, test_collection)).state;
    try std.testing.expect(!state.playing);
    const phone: p.Client = .{ .id = "device-b", .connection = "socket-b" };
    var play = testCommand(state, .play);
    play.moveOutput = false;
    state = (try transition(a, state, play, phone, 210, test_collection)).state;
    try std.testing.expect(state.playing);
    try std.testing.expectEqualStrings("device-b", state.personal.?.output.?.clientId);
}

test "transfer moves the sound to the sender or a listed device, fenced by the output it saw" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    var phone: p.Client = .{ .id = "device-b", .connection = "socket-b", .internal = true, .label = "iPhone" };
    state = (try transition(a, state, testCommand(state, .connected), phone, 110, test_collection)).state;
    phone.internal = false;
    const here = testCommand(state, .transfer);
    const moved = try transition(a, state, here, phone, 200, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, moved.outcome);
    try std.testing.expectEqualStrings("socket-b", moved.state.personal.?.output.?.connectionId);
    try std.testing.expect(moved.state.playing);
    try std.testing.expectEqual(@as(u64, 100), moved.state.positionMs);
    try std.testing.expectEqual(p.Outcome.conflict, (try transition(a, moved.state, here, test_client, 210, test_collection)).outcome);
    var back = testCommand(moved.state, .transfer);
    back.target = test_client.id;
    try std.testing.expectEqual(p.Outcome.invalid, (try transition(a, moved.state, back, phone, 220, test_collection)).outcome);
    var send = testCommand(state, .transfer);
    send.target = "device-b";
    send.playing = false;
    const paused = (try transition(a, state, send, test_client, 230, test_collection)).state;
    try std.testing.expectEqualStrings("socket-b", paused.personal.?.output.?.connectionId);
    try std.testing.expect(!paused.playing);
}

test "a saved queue forgets which clients were open" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var state = try testState(a);
    const phone: p.Client = .{ .id = "device-b", .connection = "socket-b", .internal = true, .label = "iPhone" };
    state = (try transition(a, state, testCommand(state, .connected), phone, 110, test_collection)).state;
    const stored = @import("queue_record.zig").resting(state, 200);
    try std.testing.expectEqual(@as(usize, 0), stored.personal.?.devices.len);
}

test "the play in progress moves with the sound and starts over with the next one" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const phone: p.Client = .{ .id = "phone", .connection = "phone-socket" };
    const listen: p.Listen = .{ .id = "f0e1d2c3-0000-4000-8000-000000000001", .startedAtMs = 100, .heardMs = 20_000 };
    var state = try testState(a);
    var progress = testCommand(state, .progress);
    progress.positionMs = 20_000;
    progress.listen = listen;
    state = (try transition(a, state, progress, test_client, 20_100, test_collection)).state;
    try std.testing.expectEqual(@as(u64, 20_000), state.personal.?.listen.?.heardMs);

    // the phone takes over two seconds after the last report
    const moved = (try transition(a, state, testCommand(state, .transfer), phone, 22_100, test_collection)).state;
    try std.testing.expectEqualStrings(listen.id, moved.personal.?.listen.?.id);
    try std.testing.expectEqual(@as(i64, 100), moved.personal.?.listen.?.startedAtMs);
    try std.testing.expectEqual(@as(u64, 22_000), moved.personal.?.listen.?.heardMs);

    // a device that stopped reporting adds one report at most, and a paused one adds nothing
    const late = (try transition(a, state, testCommand(state, .transfer), phone, 50_000, test_collection)).state;
    try std.testing.expectEqual(@as(u64, 25_000), late.personal.?.listen.?.heardMs);
    const paused = (try transition(a, moved, testCommand(moved, .pause), phone, 22_100, test_collection)).state;
    const resumed = (try transition(a, paused, testCommand(paused, .play), phone, 90_000, test_collection)).state;
    try std.testing.expectEqual(@as(u64, 22_000), resumed.personal.?.listen.?.heardMs);

    // an older app reports no listen and loses none; a malformed one is ignored
    var older = testCommand(moved, .progress);
    older.positionMs = 23_000;
    const kept = (try transition(a, moved, older, phone, 22_100, test_collection)).state;
    try std.testing.expectEqualStrings(listen.id, kept.personal.?.listen.?.id);
    older.listen = .{ .id = "not an id", .startedAtMs = 0, .heardMs = 0 };
    const ignored = try transition(a, moved, older, phone, 22_100, test_collection);
    try std.testing.expectEqual(p.Outcome.applied, ignored.outcome);
    try std.testing.expectEqualStrings(listen.id, ignored.state.personal.?.listen.?.id);

    // the next track, and this one played again from its end, are new listens
    const next = (try transition(a, moved, testCommand(moved, .advance), phone, 22_100, test_collection)).state;
    try std.testing.expect(next.personal.?.listen == null);
    var ended = moved;
    ended.playing = false;
    ended.positionMs = 60_000;
    const again = (try transition(a, ended, testCommand(ended, .play), phone, 90_000, test_collection)).state;
    try std.testing.expect(again.personal.?.listen == null);
}

fn fromAlbum(a: std.mem.Allocator, entry_key: []const u8, source: ?p.Source) !p.Track {
    var track = try testTrack(a, entry_key, entry_key);
    track.from = source;
    return track;
}
fn expectQueue(state: p.State, comptime expected: []const []const u8, end: u32) !void {
    try std.testing.expectEqual(expected.len, state.queue.len);
    for (expected, state.queue) |wanted, entry| {
        const split = std.mem.findScalar(u8, wanted, ':');
        try std.testing.expectEqualStrings(wanted[0 .. split orelse wanted.len], entry.key.?);
        if (split) |at| try std.testing.expectEqualStrings(wanted[at + 1 ..], entry.from.?.id) else try std.testing.expect(entry.from == null);
    }
    try std.testing.expectEqual(end, state.personal.?.explicitEnd);
}
/// current, [loose], [a1 a2 a3 from A], [b1 from B], tail
fn chunkState(a: std.mem.Allocator) !p.State {
    var state = try testState(a);
    for ([_]p.Track{
        try fromAlbum(a, "loose", null),
        try fromAlbum(a, "a1", .{ .id = "A", .label = "First" }),
        try fromAlbum(a, "a2", .{ .id = "A", .label = "First" }),
        try fromAlbum(a, "a3", .{ .id = "A", .label = "First" }),
        try fromAlbum(a, "b1", .{ .id = "B", .label = "First" }),
    }) |entry| {
        var add = testCommand(state, .enqueue);
        add.entry = entry;
        const result = try transition(a, state, add, test_client, 200, test_collection);
        try std.testing.expectEqual(p.Outcome.applied, result.outcome);
        state = result.state;
    }
    try expectQueue(state, &.{ "current", "loose", "a1:A", "a2:A", "a3:A", "b1:B", "tail" }, 6);
    return state;
}

test "clearing some tracks drops those alone, wherever the queue has got to, and putting them back keeps their place" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const state = try chunkState(a);
    var clear = testCommand(state, .removeEntries);
    clear.entryKeys = &.{ "a1", "a2", "a3" };

    // another device skipped to a1 and queued something meanwhile
    var skip = testCommand(state, .selectTrack);
    skip.entryKey = "a1";
    var later = (try transition(a, state, skip, test_client, 250, test_collection)).state;
    var add = testCommand(later, .enqueue);
    add.entry = try testTrack(a, "new", "new");
    later = (try transition(a, later, add, test_client, 260, test_collection)).state;
    const moved_on = try transition(a, later, clear, test_client, 300, test_collection);
    try expectQueue(moved_on.state, &.{ "current", "loose", "a1:A", "b1:B", "new", "tail" }, 5);
    try std.testing.expectEqual(later.occurrence, moved_on.state.occurrence);

    const cleared = (try transition(a, state, clear, test_client, 300, test_collection)).state;
    try expectQueue(cleared, &.{ "current", "loose", "b1:B", "tail" }, 3);
    try std.testing.expectEqual(p.Outcome.noop, (try transition(a, cleared, clear, test_client, 310, test_collection)).outcome);
    var undo = testCommand(cleared, .restoreEntries);
    undo.queue = &.{ try testTrack(a, "a1", "a1"), try testTrack(a, "a2", "a2"), try testTrack(a, "a3", "a3") };
    undo.from = .{ .id = "A", .label = "First" };
    undo.beforeKey = "b1";
    const restored = (try transition(a, cleared, undo, test_client, 320, test_collection)).state;
    try expectQueue(restored, &.{ "current", "loose", "a1:A", "a2:A", "a3:A", "b1:B", "tail" }, 6);
    try std.testing.expectEqual(p.Outcome.noop, (try transition(a, restored, undo, test_client, 330, test_collection)).outcome);

    // b1 is playing by the time they come back: they are next
    skip.entryKey = "b1";
    const playing = (try transition(a, cleared, skip, test_client, 320, test_collection)).state;
    try expectQueue((try transition(a, playing, undo, test_client, 330, test_collection)).state, &.{ "current", "loose", "b1:B", "a1:A", "a2:A", "a3:A", "tail" }, 6);
    // b1 is gone: they go after the other picks
    undo.beforeKey = "gone";
    try expectQueue((try transition(a, cleared, undo, test_client, 330, test_collection)).state, &.{ "current", "loose", "b1:B", "a1:A", "a2:A", "a3:A", "tail" }, 6);
}

test "the list being played clears like any other, and comes back over the suggestions that took its place" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const state = try chunkState(a);
    var clear = testCommand(state, .removeEntries);
    clear.entryKeys = &.{"tail"};
    const cleared = (try transition(a, state, clear, test_client, 300, test_collection)).state;
    try expectQueue(cleared, &.{ "current", "loose", "a1:A", "a2:A", "a3:A", "b1:B" }, 6);
    try std.testing.expect(cleared.personal.?.tailKind == null and cleared.personal.?.label == null);

    var suggest = testCommand(cleared, .appendContinuation);
    suggest.queue = &.{try testTrack(a, "idea", "idea")};
    const suggested = (try transition(a, cleared, suggest, test_client, 310, test_collection)).state;
    try expectQueue(suggested, &.{ "current", "loose", "a1:A", "a2:A", "a3:A", "b1:B", "idea" }, 6);
    var undo = testCommand(suggested, .restoreEntries);
    undo.queue = &.{try testTrack(a, "tail", "tail")};
    undo.from = .{ .id = "undo", .label = "Album" };
    undo.tail = true;
    const restored = (try transition(a, suggested, undo, test_client, 320, test_collection)).state;
    try expectQueue(restored, &.{ "current", "loose", "a1:A", "a2:A", "a3:A", "b1:B", "tail" }, 6);
    try std.testing.expectEqual(p.TailKind.collection, restored.personal.?.tailKind.?);
    try std.testing.expectEqualStrings("Album", restored.personal.?.label.?);

    // another list was started before the undo
    var start = testCommand(suggested, .playContext);
    start.queue = &.{ try testTrack(a, "x", "x"), try testTrack(a, "y", "y") };
    start.label = "Other";
    const other = (try transition(a, suggested, start, test_client, 330, test_collection)).state;
    const both = (try transition(a, other, undo, test_client, 340, test_collection)).state;
    try expectQueue(both, &.{ "x", "loose", "a1:A", "a2:A", "a3:A", "b1:B", "tail:undo", "y" }, 7);
    try std.testing.expectEqualStrings("Other", both.personal.?.label.?);
}

test "a track dragged away from its album is a pick of its own" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const state = try chunkState(a);
    var move = testCommand(state, .moveEntry);
    move.entryKey = "a3";
    move.beforeKey = "a1";
    try expectQueue((try transition(a, state, move, test_client, 300, test_collection)).state, &.{ "current", "loose", "a3:A", "a1:A", "a2:A", "b1:B", "tail" }, 6);
    move.beforeKey = "loose";
    try expectQueue((try transition(a, state, move, test_client, 300, test_collection)).state, &.{ "current", "a3", "loose", "a1:A", "a2:A", "b1:B", "tail" }, 6);
    move.entryKey = "tail";
    move.beforeKey = "a2";
    try expectQueue((try transition(a, state, move, test_client, 300, test_collection)).state, &.{ "current", "loose", "a1:A", "tail", "a2:A", "a3:A", "b1:B" }, 7);
}

test "a shuffle inside each album keeps the albums, and one across them leaves plain picks" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const state = try chunkState(a);
    var shuffle = testCommand(state, .shufflePicks);
    const queue = state.queue;
    shuffle.queue = &.{ queue[1], queue[4], queue[2], queue[3], queue[5] };
    try expectQueue((try transition(a, state, shuffle, test_client, 300, test_collection)).state, &.{ "current", "loose", "a3:A", "a1:A", "a2:A", "b1:B", "tail" }, 6);
    shuffle.queue = &.{ queue[4], queue[1], queue[2], queue[5], queue[3] };
    try expectQueue((try transition(a, state, shuffle, test_client, 300, test_collection)).state, &.{ "current", "a3", "loose", "a1", "b1", "a2", "tail" }, 6);
}

test "a track says where it came from only when it knows, and never with a name too long to show" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const state = try chunkState(a);
    const json = try std.json.Stringify.valueAlloc(a, state, .{});
    try std.testing.expectEqual(@as(usize, 4), std.mem.count(u8, json, "\"from\""));
    const read = try std.json.parseFromSliceLeaky(p.State, a, json, .{});
    try expectQueue(read, &.{ "current", "loose", "a1:A", "a2:A", "a3:A", "b1:B", "tail" }, 6);
    var add = testCommand(state, .enqueue);
    add.entry = try fromAlbum(a, "long", .{ .id = "long", .label = &@as([201]u8, @splat('x')) });
    try std.testing.expectEqual(p.Outcome.invalid, (try transition(a, state, add, test_client, 300, test_collection)).outcome);
}
