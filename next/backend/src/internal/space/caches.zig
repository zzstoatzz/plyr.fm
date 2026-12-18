//! What access checks keep across requests (see network.zig).

const std = @import("std");
const IdentityCache = @import("identity_cache.zig").IdentityCache;
const TextCache = @import("text_cache.zig").TextCache;

/// Identities and storefront documents. Past their ttl they still answer
/// while network.zig reads them again on the side, so a check never waits
/// on a cache aging out; one that fails a check (a bad signature, an
/// unreachable PDS, a receipt that doesn't verify) is dropped at once.
/// Policies and receipts come from plyr's copy of the repos
/// (access_index.zig), never from here.
pub const Caches = struct {
    identities: IdentityCache,
    /// raw DID documents verifiers read (a storefront's keys)
    documents: TextCache,

    /// side reads already started, so a burst starts one per DID
    refreshing: TextCache,

    pub const document_ttl: i64 = 10 * 60;
    pub const document_stale: i64 = 24 * 60 * 60;
    pub const refresh_hold: i64 = 30;
    pub const max_document_bytes = 64 * 1024;

    pub fn init(allocator: std.mem.Allocator, io: std.Io) Caches {
        return .{
            .identities = .init(allocator, io, 4096),
            .documents = .init(allocator, io, 256),
            .refreshing = .init(allocator, io, 256),
        };
    }

    pub fn deinit(self: *Caches) void {
        self.identities.deinit();
        self.documents.deinit();
        self.refreshing.deinit();
    }
};

test {
    _ = @import("text_cache.zig");
}
