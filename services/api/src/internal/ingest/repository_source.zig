//! Port for a bounded authoritative `com.atproto.sync.getRepo` response.

const std = @import("std");
const zat = @import("zat");

pub const Repo = struct {
    bytes: []const u8,
    /// A sparse CAR proving every record in the selected collection ranges.
    proofs: ?[]const []const u8 = null,
    release_context: *anyopaque,
    release_fn: *const fn (*anyopaque, []const u8) void,

    pub fn release(self: Repo) void {
        self.release_fn(self.release_context, self.bytes);
    }
};

pub const Source = struct {
    context: *anyopaque,
    fetch_fn: *const fn (*anyopaque, std.mem.Allocator, []const u8) Error!Repo,

    pub fn fetch(
        self: Source,
        allocator: std.mem.Allocator,
        did: []const u8,
    ) Error!Repo {
        if (zat.Did.parse(did) == null) return error.InvalidIdentity;
        const repo = try self.fetch_fn(self.context, allocator, did);
        if (repo.bytes.len == 0) {
            repo.release();
            return error.EmptyRepository;
        }
        return repo;
    }
};

/// One record's `sync.getRecord` proof, owned by the caller's allocator; null
/// when the PDS has none to give.
pub const RecordProofs = struct {
    context: *anyopaque,
    fetch_fn: *const fn (*anyopaque, std.mem.Allocator, did: []const u8, collection: []const u8, rkey: []const u8) Error!?[]const u8,

    pub fn fetch(self: RecordProofs, allocator: std.mem.Allocator, did: []const u8, collection: []const u8, rkey: []const u8) Error!?[]const u8 {
        return self.fetch_fn(self.context, allocator, did, collection, rkey);
    }
};

pub const Error = error{
    InvalidIdentity,
    EmptyRepository,
    RepositoryNotFound,
    RepositoryRateLimited,
    RepositoryUnavailable,
    RepositoryTooLarge,
    RepositoryIdentityUnavailable,
    RepositoryEndpointMissing,
    UnsafeRepositoryEndpoint,
    UnsupportedRepositoryEndpoint,
    OutOfMemory,
};
