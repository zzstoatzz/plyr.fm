//! Public read models for source-authenticated ATProto lists.
//!
//! Albums and playlists share one signed record and ordered strong-reference
//! substrate. Product semantics choose the kind and REST identifier, while the
//! projection, member availability, and provenance model remain common.

const std = @import("std");
const track = @import("track.zig");

pub const Kind = enum { album, playlist };

pub const Summary = struct {
    object: Kind,
    id: []const u8,
    record: Record,
    metadata: Metadata,
    owner: Owner,
    metrics: Metrics,
    /// Legacy album cover or the first available member's artwork.
    media: Media = .{},
    sources: Sources,
    projection: Projection,
};

pub const Media = struct {
    artwork: ?track.Artwork = null,
};

pub const Detail = struct {
    object: Kind,
    id: []const u8,
    record: Record,
    metadata: Metadata,
    owner: Owner,
    members: []const Member,
    metrics: Metrics,
    media: Media = .{},
    sources: Sources,
    projection: Projection,
};

pub const Page = struct {
    object: []const u8 = "list",
    data: []const Summary,
    has_more: bool,
    next_cursor: ?[]const u8,
};

pub const Record = struct {
    uri: []const u8,
    cid: []const u8,
    collection: []const u8,
    rkey: []const u8,
};

pub const Metadata = struct {
    name: ?[]const u8,
    cover_blob_cid: ?[]const u8 = null,
    created_at: []const u8,
    updated_at: ?[]const u8,
};

pub const Owner = struct {
    did: []const u8,
    profile: ?OwnerProfile,
};

pub const OwnerProfile = struct {
    handle: []const u8,
    display_name: []const u8,
    avatar_url: ?[]const u8,
};

pub const Member = struct {
    position: u16,
    subject: Subject,
    availability: Availability,
    track: ?track.Track,
};

pub const Subject = struct {
    uri: []const u8,
    cid: []const u8,
};

pub const Availability = enum { available, unavailable };

pub const Metrics = struct {
    member_count: usize,
    available_count: usize,
    total_plays: i64,
};

pub const Sources = struct {
    record: track.Source = .verified_repo,
    membership: track.Source = .verified_repo,
    owner_identity: track.Source = .verified_repo,
    owner_profile: track.Source,
    metrics: track.Source,
    account_availability: track.Source,
};

pub const Projection = struct {
    verification: []const u8 = "verified_repo",
    commit_cid: []const u8,
    commit_rev: []const u8,
    indexed_at_us: i64,
};

/// Same fallback the summaries use: the first available member, by position, that has artwork.
pub fn firstArtwork(members: []const Member) ?track.Artwork {
    for (members) |member| if (member.track) |value| if (value.media.artwork) |artwork| return artwork;
    return null;
}

test "a list without its own cover takes the first available member's artwork" {
    const bare: track.Track = .{
        .id = "trk_one",
        .record = .{ .uri = "at://did:plc:a/fm.plyr.track/one", .cid = "cid", .revision = null, .collection = "fm.plyr.track", .rkey = "one" },
        .metadata = .{ .title = "one", .description = null, .album = null, .duration_seconds = null, .created_at = "2026-11-17T00:00:00Z" },
        .artist = .{ .did = "did:plc:a", .profile = .{ .handle = "a.example", .display_name = "a", .avatar_url = null } },
        .media = .{ .artifacts = &.{}, .origins = &.{} },
        .access = .{ .visibility = .public, .in_discovery = true, .gate = null, .space_uri = null },
        .moderation = .{ .self_labels = &.{}, .operator_labels = &.{}, .override = null },
        .metrics = .{ .play_count = 0, .like_count = 0 },
        .projection = .{ .indexed_at = "2026-11-18T00:00:00.000000Z", .verification = .verified_repo },
    };
    var covered = bare;
    covered.media.artwork = .{ .url = "https://media.plyr.fm/images/b?did=did:plc:a", .source = .verified_repo };
    const subject: Subject = .{ .uri = bare.record.uri, .cid = "cid" };
    const members = [_]Member{
        .{ .position = 0, .subject = subject, .availability = .unavailable, .track = null },
        .{ .position = 1, .subject = subject, .availability = .available, .track = bare },
        .{ .position = 2, .subject = subject, .availability = .available, .track = covered },
    };
    try std.testing.expectEqualStrings(covered.media.artwork.?.url, firstArtwork(&members).?.url);
    try std.testing.expect(firstArtwork(members[0..2]) == null);
}
