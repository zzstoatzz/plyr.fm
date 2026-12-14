//! Prepare Zat's HTTP client for a destination-safe, address-pinned TLS dial.

const std = @import("std");
const zat = @import("zat");

/// How long a client trusts the clock and roots it last read. std.http reads
/// both once, on a client's first TLS dial, and keeps them for the client's
/// life, so a long-lived client refuses any certificate issued after that read
/// as not yet valid (TlsInitializationFailed). Reading them again on this
/// interval keeps renewed certificates working.
pub const trust_lifetime: std.Io.Duration = .fromSeconds(60 * 60);

/// The pinned-address branch connects before `Client.request`, while std.http
/// normally initializes its CA bundle and clock inside request. Initialize the
/// same shared state explicitly before the lower-level dial, and refresh it
/// once it is older than `trust_lifetime`. `now` is replaced, never cleared,
/// because std reads it without the lock while dialing.
pub fn prepare(io: std.Io, transport: *zat.HttpTransport) !void {
    try refresh(io, &transport.http_client, std.Io.Clock.real.now(io));
}

pub fn refresh(io: std.Io, client: *std.http.Client, now: std.Io.Timestamp) !void {
    if (!try stale(io, client, now)) return;
    var bundle: std.crypto.Certificate.Bundle = .empty;
    defer bundle.deinit(client.allocator);
    try bundle.rescan(client.allocator, io, now);
    try client.ca_bundle_lock.lock(io);
    defer client.ca_bundle_lock.unlock(io);
    if (client.now) |read| if (read.nanoseconds >= now.nanoseconds) return;
    client.now = now;
    std.mem.swap(std.crypto.Certificate.Bundle, &client.ca_bundle, &bundle);
}

fn stale(io: std.Io, client: *std.http.Client, now: std.Io.Timestamp) !bool {
    try client.ca_bundle_lock.lockShared(io);
    defer client.ca_bundle_lock.unlockShared(io);
    const read = client.now orelse return true;
    return read.durationTo(now).nanoseconds >= trust_lifetime.nanoseconds;
}

test "a client's clock is read again once it is older than the trust lifetime" {
    const io = std.testing.io;
    var client: std.http.Client = .{ .allocator = std.testing.allocator, .io = io };
    defer client.deinit();
    const start = std.Io.Clock.real.now(io);

    try refresh(io, &client, start);
    try std.testing.expectEqual(start.nanoseconds, client.now.?.nanoseconds);

    // within the lifetime the first read stands, so dials don't rescan roots
    const soon = start.addDuration(.fromSeconds(60));
    try refresh(io, &client, soon);
    try std.testing.expectEqual(start.nanoseconds, client.now.?.nanoseconds);

    // a certificate renewed after the first read must not look "not yet valid"
    const later = start.addDuration(trust_lifetime);
    try refresh(io, &client, later);
    try std.testing.expectEqual(later.nanoseconds, client.now.?.nanoseconds);
}
