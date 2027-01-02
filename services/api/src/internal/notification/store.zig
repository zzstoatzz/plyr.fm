//! Read port for an account's notifications.
//!
//! A notification is derived from records: another account's verified like or
//! comment on one of the recipient's tracks, another account's track that
//! features the recipient, or a record in another app that links to one of theirs. The only owned state is the recipient's read watermark.

const std = @import("std");
const scoped_record_cursor = @import("../identity/scoped_record_cursor.zig");

pub const Reason = enum {
    /// another account liked one of your tracks
    like,
    /// another account published a track that features you
    feature,
    /// another account commented on one of your tracks, and you take comments
    comment,
    /// another account linked to one of your tracks in another app
    share,

    pub fn parse(text: []const u8) ?Reason {
        return std.meta.stringToEnum(Reason, text);
    }
};

pub const Collections = struct {
    track: []const u8,
    profile: []const u8,
};

pub const ListRequest = struct {
    recipient_did: []const u8,
    collections: Collections,
    limit: usize,
    /// keyset: strictly older than this (sort instant, uri) pair
    before: ?scoped_record_cursor.Cursor,
};

pub const Author = struct {
    did: []const u8,
    handle: ?[]const u8,
    display_name: ?[]const u8,
    avatar: ?[]const u8,
};

/// What only a comment has.
pub const Comment = struct {
    text: []const u8,
    /// the moment in the track it is pinned to
    timestamp_ms: i64,
};

/// What only a share has.
pub const Share = struct {
    /// the start of the app's record names, like app.bsky
    app: []const u8,
    text: ?[]const u8,
    /// its page there, when the record says where that is
    url: ?[]const u8,
};

pub const Item = struct {
    reason: Reason,
    /// the record that caused it: the like, the comment, the share, or the featuring track
    uri: []const u8,
    cid: []const u8,
    author: Author,
    /// the recipient's track that was liked, commented on or shared, or the track featuring them
    subject_uri: []const u8,
    subject_title: []const u8,
    /// the record's own createdAt, as written
    created_at: []const u8,
    /// when plyr orders and reads it: the record's createdAt, or when plyr
    /// first indexed it if the record claims a later time
    sort_at_us: i64,
    /// present exactly when `reason` is `comment`
    comment: ?Comment = null,
    /// present exactly when `reason` is `share`
    share: ?Share = null,
};

pub const Listing = struct {
    items: []Item,
    /// how far the recipient has read; null before the first time
    seen_at_us: ?i64,
};

/// Counting stops here: nobody reads "4,812 unread", and an artist who has
/// never opened their notifications would pay for all of them on every visit.
pub const unread_cap = 100;

pub const NotificationStore = struct {
    context: *anyopaque,
    list_fn: *const fn (*anyopaque, std.mem.Allocator, ListRequest) Error!Listing,
    count_unread_fn: *const fn (*anyopaque, []const u8, Collections) Error!i64,
    mark_seen_fn: *const fn (*anyopaque, []const u8, []const u8) Error!i64,

    pub const Error = error{
        IndexUnavailable,
        CorruptProjection,
        OutOfMemory,
    };

    pub fn list(self: NotificationStore, allocator: std.mem.Allocator, request: ListRequest) Error!Listing {
        return self.list_fn(self.context, allocator, request);
    }

    /// Notifications after the recipient's watermark, up to `unread_cap`.
    pub fn countUnread(self: NotificationStore, recipient_did: []const u8, collections: Collections) Error!i64 {
        return self.count_unread_fn(self.context, recipient_did, collections);
    }

    /// Advances the watermark to `seen_at` (an atproto datetime from 1970
    /// on), never backwards and never past now; returns the watermark stored.
    pub fn markSeen(self: NotificationStore, recipient_did: []const u8, seen_at: []const u8) Error!i64 {
        return self.mark_seen_fn(self.context, recipient_did, seen_at);
    }
};
