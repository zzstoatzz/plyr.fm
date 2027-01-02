//! Proves what one record says now: its `sync.getRecord` proof from the
//! author's own PDS, checked against their current signing key.

const std = @import("std");
const signing_key = @import("signing_key.zig");
const repository_source = @import("repository_source.zig");
const verifier = @import("../projection/record_proof_verifier.zig");

pub const RecordProver = struct {
    keys: signing_key.Resolver,
    proofs: repository_source.RecordProofs,

    /// Everything returned lives in `arena`.
    pub fn prove(self: RecordProver, arena: std.mem.Allocator, did: []const u8, collection: []const u8, rkey: []const u8) !verifier.RecordState {
        const path = try arena.print("{s}/{s}", .{ collection, rkey });
        const proof = (try self.proofs.fetch(arena, did, collection, rkey)) orelse return error.NoRecordProof;
        const key = try self.keys.resolve(arena, did, false);
        return verifier.verifyRecord(arena, proof, path, did, key.publicKey()) catch |err| switch (err) {
            // the key may have changed since it was cached
            error.SignatureVerificationFailed => {
                const fresh = try self.keys.resolve(arena, did, true);
                return verifier.verifyRecord(arena, proof, path, did, fresh.publicKey());
            },
            else => return err,
        };
    }
};
