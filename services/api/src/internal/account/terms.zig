//! Which version of plyr.fm's terms each account accepted, and when: plyr's
//! own record of an agreement, kept in `plyr_account.terms_acceptances`
//! (migration 0078). The coordinator is its only writer.

const std = @import("std");
const pg = @import("pg");
const postgres_test_lock = @import("../testing/postgres_lock.zig");

/// The date of the last change to the terms or privacy policy that people
/// must agree to. packages/core/src/terms.ts carries the same value and the copy
/// for it; core's tests hold the two together.
pub const current_version = "2026-12-17";

pub const Source = enum { web, ios };

pub const Status = struct {
    current: []const u8 = current_version,
    /// the version this account accepted most recently, if any
    accepted: ?[]const u8,
};

pub const Terms = struct {
    pool: *pg.Pool,

    pub fn status(self: Terms, allocator: std.mem.Allocator, owner: []const u8) !Status {
        var row = try self.pool.row(latest_sql, .{owner}) orelse return .{ .accepted = null };
        defer row.deinit() catch {};
        return .{ .accepted = try allocator.dupe(u8, try row.get([]const u8, 0)) };
    }

    pub fn acceptedCurrent(self: Terms, owner: []const u8) !bool {
        var row = try self.pool.row(current_sql, .{ owner, current_version }) orelse return false;
        defer row.deinit() catch {};
        return true;
    }

    /// Records that the owner accepted `version`. Only the current version can
    /// be accepted, so a client showing old terms can't agree to them now.
    pub fn accept(self: Terms, owner: []const u8, version: []const u8, source: Source) !void {
        if (!std.mem.eql(u8, version, current_version)) return error.StaleTerms;
        _ = try self.pool.exec(accept_sql, .{ owner, version, @tagName(source) });
    }
};

const latest_sql =
    \\SELECT version FROM plyr_account.terms_acceptances
    \\WHERE owner_did = $1 ORDER BY accepted_at DESC, version DESC LIMIT 1
;
const current_sql =
    \\SELECT 1 FROM plyr_account.terms_acceptances WHERE owner_did = $1 AND version = $2
;
const accept_sql =
    \\INSERT INTO plyr_account.terms_acceptances (owner_did, version, source)
    \\VALUES ($1, $2, $3) ON CONFLICT (owner_did, version) DO NOTHING
;

test "terms acceptances are kept per account and version, first time wins" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    const uri = try std.Uri.parse(std.mem.span(url_z));
    var pool = try pg.Pool.initUri(io, allocator, uri, .{ .size = 1 });
    defer pool.deinit();
    var name = try pool.row("SELECT current_database()", .{}) orelse return error.MissingDatabase;
    const disposable = std.mem.eql(u8, try name.get([]const u8, 0), "zig_test");
    try name.deinit();
    if (!disposable) return error.UnsafeTestDatabase;
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{}) catch null;
    _ = try pool.exec(@embedFile("migration_0078_terms_acceptances"), .{});

    const terms: Terms = .{ .pool = pool };
    const owner = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const none = try terms.status(allocator, owner);
    try std.testing.expectEqual(@as(?[]const u8, null), none.accepted);
    try std.testing.expect(!try terms.acceptedCurrent(owner));

    _ = try pool.exec("INSERT INTO plyr_account.terms_acceptances (owner_did, version, accepted_at, source) VALUES ($1, '2026-08-04', '2026-09-01T00:00:00Z', 'legacy')", .{owner});
    const legacy = try terms.status(allocator, owner);
    defer allocator.free(legacy.accepted.?);
    try std.testing.expectEqualStrings("2026-08-04", legacy.accepted.?);
    try std.testing.expect(!try terms.acceptedCurrent(owner));

    try std.testing.expectError(error.StaleTerms, terms.accept(owner, "2026-08-04", .web));
    try terms.accept(owner, current_version, .ios);
    var first = try pool.row("SELECT accepted_at::text, source FROM plyr_account.terms_acceptances WHERE owner_did = $1 AND version = $2", .{ owner, current_version }) orelse return error.MissingRow;
    const first_at = try allocator.dupe(u8, try first.get([]const u8, 0));
    defer allocator.free(first_at);
    try std.testing.expectEqualStrings("ios", try first.get([]const u8, 1));
    try first.deinit();
    try terms.accept(owner, current_version, .web);
    var again = try pool.row("SELECT accepted_at::text, source, (SELECT count(*) FROM plyr_account.terms_acceptances WHERE owner_did = $1) FROM plyr_account.terms_acceptances WHERE owner_did = $1 AND version = $2", .{ owner, current_version }) orelse return error.MissingRow;
    try std.testing.expectEqualStrings(first_at, try again.get([]const u8, 0));
    try std.testing.expectEqualStrings("ios", try again.get([]const u8, 1));
    try std.testing.expectEqual(@as(i64, 2), try again.get(i64, 2));
    try again.deinit();

    try std.testing.expect(try terms.acceptedCurrent(owner));
    const now = try terms.status(allocator, owner);
    defer allocator.free(now.accepted.?);
    try std.testing.expectEqualStrings(current_version, now.accepted.?);
    try std.testing.expect(!try terms.acceptedCurrent("did:plc:bbbbbbbbbbbbbbbbbbbbbbbb"));
}
