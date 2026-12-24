//! The `#atproto` keys of accounts that call plyr's services, kept between
//! requests so that proving who is asking doesn't wait on plc.directory every
//! time.
//!
//! A kept key can outlive the account's own change of key, so it is short
//! lived: past `fresh_s` it is read again on the side while it still answers,
//! past `gone_s` the request waits for a new one. A signature it doesn't
//! verify gets it read again at once (`service_auth.verifyWith`), which is how
//! a changed key starts working.

const std = @import("std");
const zat = @import("zat");
const lru = @import("../cache/lru.zig");

/// tabs poll every minute or so, so someone who is around never waits
const fresh_s: i64 = 5 * 60;
/// the longest a key its owner has replaced can still sign in here
pub const gone_s: i64 = 15 * 60;
/// a key read this recently is the account's key: a bad signature is the
/// token's fault, and forged ones can't make plyr ask the directory each time
pub const settled_s: i64 = 10;
/// how long one side read has before another may start
const side_read_s: i64 = 30;
/// about 250 bytes each
const capacity = 4096;

pub const Key = struct {
    read_at: i64,
    /// when a side read last started
    rereading_at: i64 = std.math.minInt(i32),
    buffer: [128]u8 = undefined,
    len: u8,

    pub fn multibase(self: *const Key) []const u8 {
        return self.buffer[0..self.len];
    }
};

pub const Error = error{
    /// the document isn't the account's, or names no key of its own
    InvalidIdentity,
    /// the document couldn't be read
    IdentityUnavailable,
    OutOfMemory,
};

pub const SigningKeys = struct {
    io: std.Io,
    kept: lru.Lru(Key),
    /// kept too, so a read usually skips a new TLS connection
    resolver: zat.DidResolver,
    /// one read at a time uses `resolver`; others at that moment bring their own
    resolving: std.Io.Mutex = .init,

    pub fn init(allocator: std.mem.Allocator, io: std.Io, plc_url: []const u8) SigningKeys {
        var resolver = zat.DidResolver.init(io, allocator);
        resolver.plc_url = plc_url;
        return .{ .io = io, .kept = .init(allocator, io, capacity), .resolver = resolver };
    }

    pub fn deinit(self: *SigningKeys) void {
        self.resolver.deinit();
        self.kept.deinit();
    }

    pub fn find(self: *SigningKeys, did_text: []const u8, now: i64) Error!Key {
        const key = self.kept.get(did_text) orelse return self.read(did_text, now);
        const age = now - key.read_at;
        if (age >= gone_s) {
            self.forget(did_text);
            return self.read(did_text, now);
        }
        if (age >= fresh_s and now - key.rereading_at >= side_read_s) self.readAside(did_text, key, now);
        return key;
    }

    /// The key in the account's document now, kept for the next request.
    pub fn read(self: *SigningKeys, did_text: []const u8, now: i64) Error!Key {
        const did = zat.Did.parse(did_text) orelse return error.InvalidIdentity;
        if (self.resolving.tryLock()) {
            defer self.resolving.unlock(self.io);
            return self.readWith(&self.resolver, did, now);
        }
        var resolver = zat.DidResolver.init(self.io, self.resolver.allocator);
        defer resolver.deinit();
        resolver.plc_url = self.resolver.plc_url;
        return self.readWith(&resolver, did, now);
    }

    pub fn forget(self: *SigningKeys, did_text: []const u8) void {
        _ = self.kept.remove(did_text);
    }

    fn readWith(self: *SigningKeys, resolver: *zat.DidResolver, did: zat.Did, now: i64) Error!Key {
        var document = resolver.resolve(did) catch |err| return switch (err) {
            error.OutOfMemory => error.OutOfMemory,
            error.DidDocumentIdMismatch => error.InvalidIdentity,
            else => error.IdentityUnavailable,
        };
        defer document.deinit();
        if (!std.mem.eql(u8, document.id, did.raw)) return error.InvalidIdentity;
        const method = document.signingKey() orelse return error.InvalidIdentity;
        if (!std.mem.eql(u8, method.controller, did.raw)) return error.InvalidIdentity;
        const text = method.public_key_multibase;
        var key: Key = .{ .read_at = now, .len = 0 };
        // longer than any key an account can sign with
        if (text.len == 0 or text.len > key.buffer.len) return error.InvalidIdentity;
        @memcpy(key.buffer[0..text.len], text);
        key.len = @intCast(text.len);
        // one that can't be kept still answers this request
        self.kept.put(did.raw, key) catch {};
        return key;
    }

    fn readAside(self: *SigningKeys, did_text: []const u8, key: Key, now: i64) void {
        var marked = key;
        marked.rereading_at = now;
        self.kept.put(did_text, marked) catch return;
        const gpa = std.heap.smp_allocator;
        const owned = gpa.dupe(u8, did_text) catch return;
        const thread = std.Thread.spawn(.{}, struct {
            fn run(keys: *SigningKeys, did: []const u8, at: i64) void {
                defer std.heap.smp_allocator.free(did);
                _ = keys.read(did, at) catch |err| switch (err) {
                    // the document no longer vouches for the key
                    error.InvalidIdentity => keys.forget(did),
                    error.IdentityUnavailable, error.OutOfMemory => std.log.info("signing key of {s} not reread: {}", .{ did, err }),
                };
            }
        }.run, .{ self, owned, now }) catch return gpa.free(owned);
        thread.detach();
    }
};
