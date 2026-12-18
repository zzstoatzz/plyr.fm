//! What access checks keep across requests (see network.zig).

const std = @import("std");
const IdentityCache = @import("identity_cache.zig").IdentityCache;
const TextCache = @import("text_cache.zig").TextCache;

/// What access checks keep across requests. Policies are always read live,
/// so a who-can-listen change or a new purchase counts on the next check.
pub const Caches = struct {
    identities: IdentityCache,
    /// raw DID documents verifiers read (a storefront's keys), for `document_ttl`
    documents: TextCache,
    /// receipts that verified; bazaar has no voiding, so a held receipt stays held
    receipts: TextCache,

    pub const document_ttl: i64 = 10 * 60;
    pub const receipt_ttl: i64 = 60 * 60;
    pub const max_document_bytes = 64 * 1024;

    pub fn init(allocator: std.mem.Allocator, io: std.Io) Caches {
        return .{
            .identities = .init(allocator, io, 4096),
            .documents = .init(allocator, io, 256),
            .receipts = .init(allocator, io, 4096),
        };
    }

    pub fn deinit(self: *Caches) void {
        self.identities.deinit();
        self.documents.deinit();
        self.receipts.deinit();
    }
};

test {
    _ = @import("text_cache.zig");
}
