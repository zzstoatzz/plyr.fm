const std = @import("std");
const zat = @import("zat");
const playback = @import("../domain/playback.zig");
const track_id = @import("../identity/track_id.zig");
const PlaybackStore = @import("../index/playback_store.zig").PlaybackStore;
const managed_space = @import("../space/managed_space.zig");

pub const Result = union(enum) {
    found: playback.Playback,
    invalid_id,
    not_found,
    internal_error,
    unavailable,
};

/// A blob whose copy has failed this often (backing off from a minute) is not coming.
pub const max_copy_attempts = 5;

pub fn execute(
    allocator: std.mem.Allocator,
    store: ?PlaybackStore,
    expected_collection: []const u8,
    id: []const u8,
) Result {
    const decoded = allocator.alloc(u8, track_id.decodedLength(id)) catch return .unavailable;
    const at_uri = track_id.decode(decoded, id) catch return .invalid_id;
    const parsed = zat.AtUri.parse(at_uri) orelse return .invalid_id;
    const collection = parsed.collection() orelse return .invalid_id;
    if (!std.mem.eql(u8, collection, expected_collection)) return .not_found;

    const configured_store = store orelse return .unavailable;
    const candidate = configured_store.getByUri(allocator, at_uri) catch |err| {
        switch (err) {
            error.CorruptProjection => std.log.err("corrupt playback projection for {s}", .{at_uri}),
            error.IndexUnavailable => std.log.err("playback index unavailable for {s}", .{at_uri}),
            error.OutOfMemory => {},
        }
        return classifyStoreError(err);
    } orelse return .not_found;

    if (candidate.audio_space) |text| {
        // the projection only admits audio the track's author wrote, in any authority's space
        const space = managed_space.SpaceRecordUri.parse(text) orelse return .internal_error;
        if (!std.mem.eql(u8, space.repo, parsed.authority())) return .internal_error;
        return .{ .found = .{
            .track_id = id,
            .record = .{
                .uri = candidate.record_uri,
                .cid = candidate.record_cid,
                .revision = candidate.revision,
            },
            .availability = .{
                .status = .gated,
                .space = .{ .uri = space.space_uri, .record = text, .gate = space.space.skey },
            },
        } };
    }

    // a legacy gate is owner-only on next: its audio stayed with legacy, so the track is hidden like getTrack hides it
    if (candidate.visibility == .supporters or candidate.gate_type != null)
        return .not_found;

    if (candidate.broken) |broken| return .{ .found = .{
        .track_id = id,
        .record = .{
            .uri = candidate.record_uri,
            .cid = candidate.record_cid,
            .revision = candidate.revision,
        },
        .availability = .{
            .status = switch (broken) {
                .damaged => .damaged,
                .gone => .unavailable,
            },
            .artifact = candidate.artifact,
        },
    } };

    const selected = if (candidate.closed) null else candidate.verified_delivery orelse candidate.authored_delivery;
    const copying = candidate.closed or selected == null and candidate.artifact != null and candidate.copy_attempts < max_copy_attempts;
    return .{ .found = .{
        .track_id = id,
        .record = .{
            .uri = candidate.record_uri,
            .cid = candidate.record_cid,
            .revision = candidate.revision,
        },
        .availability = if (selected) |delivery| .{
            .status = .available,
            .artifact = candidate.artifact,
            .delivery = delivery,
        } else .{
            .status = if (copying) .preparing else .unavailable,
            .artifact = candidate.artifact,
        },
    } };
}

fn classifyStoreError(err: PlaybackStore.Error) Result {
    return switch (err) {
        error.CorruptProjection => .internal_error,
        error.IndexUnavailable, error.OutOfMemory => .unavailable,
    };
}

const FakeStore = struct {
    expected_uri: []const u8,
    candidate: ?playback.Candidate,

    fn store(self: *FakeStore) PlaybackStore {
        return .{ .context = self, .get_by_uri_fn = getOpaque };
    }

    fn getOpaque(
        context: *anyopaque,
        _: std.mem.Allocator,
        uri: []const u8,
    ) PlaybackStore.Error!?playback.Candidate {
        const self: *FakeStore = @ptrCast(@alignCast(context));
        if (!std.mem.eql(u8, self.expected_uri, uri)) return error.CorruptProjection;
        return self.candidate;
    }
};

fn fixtureCandidate(uri: []const u8) playback.Candidate {
    return .{
        .record_uri = uri,
        .record_cid = "bafyrecord",
        .revision = "3m123rev",
        .visibility = .public,
        .gate_type = null,
        .artifact = null,
        .verified_delivery = null,
        .authored_delivery = .{
            .url = "https://audio.example/track.mp3",
            .media_type = "audio/mpeg",
            .artifact_cid = null,
            .source = .authored_record,
            .integrity = .unverified,
        },
    };
}

test "playback IDs are canonical and delivery preference is explicit" {
    const uri = "at://did:plc:artist/fm.plyr.dev.track/track";
    var id_buffer: [256]u8 = undefined;
    const id = try track_id.encode(&id_buffer, uri);
    var value = fixtureCandidate(uri);
    value.verified_delivery = .{
        .url = "https://verified.example/track.mp3",
        .media_type = "audio/mpeg",
        .artifact_cid = "bafyblob",
        .source = .verified_delivery,
        .integrity = .verified_blob_cid,
    };
    var fake: FakeStore = .{ .expected_uri = uri, .candidate = value };
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();

    const result = execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id);
    try std.testing.expectEqual(playback.DeliverySource.verified_delivery, result.found.availability.delivery.?.source);
    try std.testing.expectEqualStrings("https://verified.example/track.mp3", result.found.availability.delivery.?.url);
    try std.testing.expectEqual(Result.not_found, execute(arena.allocator(), fake.store(), "fm.plyr.track", id));
    try std.testing.expectEqual(Result.invalid_id, execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", "42"));
}

test "legacy gates hide playback and missing delivery is represented" {
    const uri = "at://did:plc:artist/fm.plyr.dev.track/track";
    var id_buffer: [256]u8 = undefined;
    const id = try track_id.encode(&id_buffer, uri);
    var value = fixtureCandidate(uri);
    value.gate_type = "any";
    var fake: FakeStore = .{ .expected_uri = uri, .candidate = value };
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    try std.testing.expectEqual(Result.not_found, execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id));

    value.gate_type = null;
    value.authored_delivery = null;
    fake.candidate = value;
    const unavailable = execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id);
    try std.testing.expectEqual(playback.AvailabilityStatus.unavailable, unavailable.found.availability.status);
    try std.testing.expect(unavailable.found.availability.delivery == null);
}

test "a broken file is said to be damaged or unavailable, not handed out" {
    const uri = "at://did:plc:artist/fm.plyr.dev.track/track";
    var id_buffer: [256]u8 = undefined;
    const id = try track_id.encode(&id_buffer, uri);
    var value = fixtureCandidate(uri);
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    inline for (.{ .{ .damaged, .damaged }, .{ .gone, .unavailable } }) |case| {
        value.broken = case[0];
        var fake: FakeStore = .{ .expected_uri = uri, .candidate = value };
        const result = execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id);
        try std.testing.expectEqual(@as(playback.AvailabilityStatus, case[1]), result.found.availability.status);
        try std.testing.expect(result.found.availability.delivery == null);
    }
}

test "gated playback points at the artist's space instead of denying" {
    const uri = "at://did:plc:artist/fm.plyr.dev.track/track";
    var id_buffer: [256]u8 = undefined;
    const id = try track_id.encode(&id_buffer, uri);
    var value = fixtureCandidate(uri);
    value.gate_type = "any";
    value.authored_delivery = null;
    value.audio_space = "at://did:plc:artist/space/fm.plyr.dev.audio/supporters/did:plc:artist/fm.plyr.dev.track/track";
    var fake: FakeStore = .{ .expected_uri = uri, .candidate = value };
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const gated = execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id);
    try std.testing.expectEqual(playback.AvailabilityStatus.gated, gated.found.availability.status);
    const space = gated.found.availability.space.?;
    try std.testing.expectEqualStrings("at://did:plc:artist/space/fm.plyr.dev.audio/supporters", space.uri);
    try std.testing.expectEqualStrings("supporters", space.gate);
    try std.testing.expect(gated.found.availability.delivery == null);

    // a space a store runs is followed when the artist wrote the audio in it
    value.audio_space = "at://did:web:store.example/space/fm.plyr.dev.audio/3album/did:plc:artist/fm.plyr.dev.track/track";
    fake.candidate = value;
    const stored = execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id);
    try std.testing.expectEqualStrings("at://did:web:store.example/space/fm.plyr.dev.audio/3album", stored.found.availability.space.?.uri);

    // audio someone else wrote is a corrupt projection, never followed
    value.audio_space = "at://did:plc:mallory/space/fm.plyr.dev.audio/supporters/did:plc:mallory/fm.plyr.dev.track/track";
    fake.candidate = value;
    try std.testing.expectEqual(Result.internal_error, execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id));
}

test "playback store errors preserve corruption and availability" {
    try std.testing.expectEqual(Result.internal_error, classifyStoreError(error.CorruptProjection));
    try std.testing.expectEqual(Result.unavailable, classifyStoreError(error.IndexUnavailable));
    try std.testing.expectEqual(Result.unavailable, classifyStoreError(error.OutOfMemory));
}

test "a verified blob awaiting its streaming copy is preparing until the copy gives up" {
    const uri = "at://did:plc:artist/fm.plyr.dev.track/track";
    var id_buffer: [256]u8 = undefined;
    const id = try track_id.encode(&id_buffer, uri);
    var value = fixtureCandidate(uri);
    value.authored_delivery = null;
    value.artifact = .{ .cid = "bafkreiblob", .media_type = "audio/x-m4a", .byte_length = 510621 };
    var fake: FakeStore = .{ .expected_uri = uri, .candidate = value };
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const preparing = execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id);
    try std.testing.expectEqual(playback.AvailabilityStatus.preparing, preparing.found.availability.status);
    try std.testing.expect(preparing.found.availability.delivery == null);

    value.copy_attempts = max_copy_attempts;
    fake.candidate = value;
    const failed = execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id);
    try std.testing.expectEqual(playback.AvailabilityStatus.unavailable, failed.found.availability.status);
}

test "a file that isn't served yet is preparing, not handed out" {
    const uri = "at://did:plc:artist/fm.plyr.dev.track/track";
    var id_buffer: [256]u8 = undefined;
    const id = try track_id.encode(&id_buffer, uri);
    var value = fixtureCandidate(uri);
    value.closed = true;
    var fake: FakeStore = .{ .expected_uri = uri, .candidate = value };
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const result = execute(arena.allocator(), fake.store(), "fm.plyr.dev.track", id);
    try std.testing.expectEqual(playback.AvailabilityStatus.preparing, result.found.availability.status);
    try std.testing.expect(result.found.availability.delivery == null);
}
