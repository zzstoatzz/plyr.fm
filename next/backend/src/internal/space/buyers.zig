//! Who bought a track: the accounts holding a storefront receipt for what the
//! artist's receipt rule on that track's space names. Receipts are public
//! records in buyers' repos; plyr reads them from its proven copy
//! (access_index.zig) and counts one only when its store's signature checks
//! out, through the same verifier checkAccess uses. Nobody is listed on
//! plyr's word alone.

const std = @import("std");
const pg = @import("pg");
const zat = @import("zat");
const policy = @import("policy.zig");
const access = @import("access.zig");
const bazaar = @import("bazaar.zig");
const lexicon_value = @import("../atproto/lexicon_value.zig");

const log = std.log.scoped(.buyers);

/// most buyers listed for one track
pub const max_buyers = 100;
/// most candidates read per rule: more than are listed, so receipts that fail
/// verification can't crowd real buyers out of the list
pub const max_candidates = 300;

pub const Profile = struct {
    handle: []const u8,
    display_name: []const u8,
    avatar_url: ?[]const u8,
};

pub const Buyer = struct {
    did: []const u8,
    profile: ?Profile,
};

/// What buying opens this track: one entry per distinct receipt rule.
pub const Good = struct {
    format: []const u8,
    issuer: []const u8,
    good: []const u8,
};

pub const Page = struct {
    data: []const Buyer,
    goods: []const Good,
};

/// The receipt rules among `policies` that open `space`, once each.
pub fn receiptRules(a: std.mem.Allocator, policies: []const policy.Policy, space: []const u8) ![]const policy.Receipt {
    var out: std.ArrayList(policy.Receipt) = .empty;
    for (policies) |entry| {
        if (!policy.opens(entry, space)) continue;
        const receipt = switch (entry.rule) {
            .receipt => |value| value,
            else => continue,
        };
        const seen = for (out.items) |kept| {
            if (std.mem.eql(u8, kept.format, receipt.format) and std.mem.eql(u8, kept.issuer, receipt.issuer) and
                std.mem.eql(u8, kept.good, receipt.good)) break true;
        } else false;
        if (!seen) try out.append(a, receipt);
    }
    return out.toOwnedSlice(a);
}

pub const Sources = struct {
    pool: *pg.Pool,
    policies: access.PolicySource,
    evidence: policy.Evidence,
    policy_collection: []const u8,
    space_type: []const u8,
    profile_collection: []const u8,
};

/// Everyone holding a verified receipt for what opens `space` (owned by
/// `artist`), most recently seen first, and the goods that count. Stops at
/// `max_buyers`; when the request runs out of time the list is what was
/// verified by then.
pub fn list(a: std.mem.Allocator, sources: Sources, artist: []const u8, space: []const u8) !Page {
    const policies = try sources.policies.list(a, artist, sources.policy_collection, sources.space_type);
    const rules = try receiptRules(a, policies, space);
    var goods: std.ArrayList(Good) = .empty;
    var buyers: std.ArrayList(Buyer) = .empty;
    var failed: usize = 0;
    scan: for (rules) |rule| {
        try goods.append(a, .{ .format = rule.format, .issuer = rule.issuer, .good = rule.good });
        if (buyers.items.len >= max_buyers) continue;
        for (try candidates(a, sources.pool, rule, sources.profile_collection)) |candidate| {
            if (buyers.items.len >= max_buyers) continue :scan;
            const known = for (buyers.items) |kept| {
                if (std.mem.eql(u8, kept.did, candidate.did)) break true;
            } else false;
            if (known) continue;
            const held = sources.evidence.holds(a, candidate.did, artist, rule) catch |err| switch (err) {
                error.OutOfMemory => return err,
                error.AuthorizationUnavailable => {
                    log.warn("buyers of {s} cut short at {d}: out of time", .{ space, buyers.items.len });
                    break :scan;
                },
                else => {
                    failed += 1;
                    continue;
                },
            };
            if (held) try buyers.append(a, candidate);
        }
    }
    if (failed > 0) log.warn("buyers of {s}: {d} receipts could not be checked", .{ space, failed });
    return .{ .data = try buyers.toOwnedSlice(a), .goods = try goods.toOwnedSlice(a) };
}

/// Accounts whose copied receipts claim to buy `rule.good` from
/// `rule.issuer`, one row per account. Only a filter: the fields it reads
/// are bazaar's and unsigned, so the verifier decides afterwards. Formats
/// no verifier reads have no candidates.
pub fn candidates(a: std.mem.Allocator, pool: *pg.Pool, rule: policy.Receipt, profile_collection: []const u8) ![]const Buyer {
    if (!std.mem.eql(u8, rule.format, bazaar.receipt_collection) and !std.mem.eql(u8, rule.format, bazaar.id)) return &.{};
    var result = try pool.query(candidates_sql, .{ bazaar.receipt_collection, rule.issuer, rule.good, profile_collection, @as(i64, max_candidates) });
    defer result.deinit();
    var out: std.ArrayList(Buyer) = .empty;
    while (try result.next()) |row| {
        const did = try a.dupe(u8, try row.get([]const u8, 0));
        if (zat.Did.parse(did) == null) continue;
        const handle = try row.get(?[]const u8, 1);
        const display_name = try row.get(?[]const u8, 2);
        const avatar = try row.get(?[]const u8, 3);
        const profile: ?Profile = if (handle != null and display_name != null and zat.Handle.parse(handle.?) != null) .{
            .handle = try a.dupe(u8, handle.?),
            .display_name = try a.dupe(u8, display_name.?),
            .avatar_url = if (avatar) |url| if (lexicon_value.validUri(url)) try a.dupe(u8, url) else null else null,
        } else null;
        try out.append(a, .{ .did = did, .profile = profile });
    }
    return out.toOwnedSlice(a);
}

// receipts claiming the good, whether bought outright or granted with
// something bigger, newest copied first (purchasedAt is unsigned until the
// verifier runs, so it can't order anything); copies still waiting to be
// proven are skipped; an account known to be unavailable is left out
const candidates_sql =
    \\WITH claimed AS (
    \\  SELECT r.owner_did, max(r.indexed_at_us) AS seen_at
    \\  FROM plyr_index.access_records AS r
    \\  WHERE r.collection = $1 AND NOT r.deleted AND NOT r.unproven
    \\    AND r.record_json::jsonb ->> 'storefrontDid' = $2
    \\    AND (r.record_json::jsonb -> 'purchasedGood' ->> 'uri' = $3
    \\      OR EXISTS (
    \\        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.record_json::jsonb -> 'grantedItems') = 'array'
    \\          THEN r.record_json::jsonb -> 'grantedItems' ELSE '[]'::jsonb END) AS item
    \\        WHERE item ->> 'uri' = $3))
    \\  GROUP BY r.owner_did
    \\)
    \\SELECT
    \\  claimed.owner_did,
    \\  lower(actor.handle),
    \\  actor.display_name,
    \\  CASE WHEN actor.did IS NULL THEN NULL ELSE CASE WHEN actor.avatar_url IS NOT NULL AND profile.avatar LIKE 'https://cdn.bsky.app/img/avatar/plain/%' THEN actor.avatar_url ELSE COALESCE(NULLIF(profile.avatar, ''), actor.avatar_url) END END
    \\FROM claimed
    \\LEFT JOIN plyr_index.account_availability AS availability ON availability.repo_did = claimed.owner_did
    \\LEFT JOIN plyr_index.actor_identities AS actor ON actor.did = claimed.owner_did
    \\LEFT JOIN plyr_index.profile_records AS profile
    \\  ON profile.owner_did = claimed.owner_did AND profile.collection = $4
    \\  AND profile.rkey = 'self' AND NOT profile.deleted
    \\WHERE availability.repo_did IS NULL OR availability.available
    \\ORDER BY claimed.seen_at DESC, claimed.owner_did
    \\LIMIT $5::bigint
;

const test_space = "at://did:plc:artist/space/fm.plyr.audio/3rise";
const other_space = "at://did:plc:artist/space/fm.plyr.audio/3other";

test "receipt rules: only the ones naming the space, once each" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const rule: policy.Receipt = .{ .format = bazaar.receipt_collection, .issuer = "did:web:shop.example", .good = "at://did:plc:artist/x.catalog.item/3a" };
    const policies = [_]policy.Policy{
        .{ .uri = "at://did:plc:artist/fm.plyr.policy/1", .spaces = &.{test_space}, .rule = .{ .receipt = rule } },
        .{ .uri = "at://did:plc:artist/fm.plyr.policy/2", .spaces = &.{ other_space, test_space }, .rule = .{ .receipt = rule } },
        .{ .uri = "at://did:plc:artist/fm.plyr.policy/3", .spaces = &.{test_space}, .rule = .signed_in },
        .{ .uri = "at://did:plc:artist/fm.plyr.policy/4", .spaces = &.{other_space}, .rule = .{ .receipt = .{ .format = rule.format, .issuer = rule.issuer, .good = "at://did:plc:artist/x.catalog.item/3b" } } },
    };
    const rules = try receiptRules(a, &policies, test_space);
    try std.testing.expectEqual(@as(usize, 1), rules.len);
    try std.testing.expectEqualStrings(rule.good, rules[0].good);
    try std.testing.expectEqual(@as(usize, 0), (try receiptRules(a, &policies, "at://did:plc:artist/space/fm.plyr.audio/3none")).len);
}

const Fake = struct {
    policies: []const policy.Policy,
    /// buyers whose receipts verify
    verified: []const []const u8,
    checks: usize = 0,
    /// every check past the offline account hits the request deadline
    out_of_time: bool = false,

    fn source(self: *Fake) access.PolicySource {
        return .{ .context = self, .list_fn = listPolicies };
    }
    fn evidence(self: *Fake) policy.Evidence {
        return .{ .context = self, .payments_fn = payments, .receipts_fn = holds };
    }
    fn listPolicies(context: *anyopaque, _: std.mem.Allocator, authority: []const u8, _: []const u8, _: []const u8) anyerror![]const policy.Policy {
        const self: *Fake = @ptrCast(@alignCast(context));
        try std.testing.expectEqualStrings("did:plc:artist", authority);
        return self.policies;
    }
    fn payments(_: *anyopaque, _: std.mem.Allocator, _: []const u8, _: []const u8, _: policy.Brokers) anyerror![]const policy.Payment {
        return error.Unexpected;
    }
    fn holds(context: *anyopaque, _: std.mem.Allocator, reader: []const u8, authority: []const u8, _: policy.Receipt) anyerror!bool {
        const self: *Fake = @ptrCast(@alignCast(context));
        try std.testing.expectEqualStrings("did:plc:artist", authority);
        self.checks += 1;
        if (std.mem.eql(u8, reader, "did:plc:offline")) return error.UpstreamUnavailable;
        if (self.out_of_time) return error.AuthorizationUnavailable;
        for (self.verified) |did| if (std.mem.eql(u8, did, reader)) return true;
        return false;
    }
};

test "PostgreSQL buyers: claimed receipts for the good, verified, newest first" {
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const lock = @import("../testing/postgres_lock.zig");
    lock.lock(io);
    defer lock.unlock(io);
    var pool = try pg.Pool.initUri(io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 1 });
    defer pool.deinit();
    {
        var row = try pool.row("SELECT current_database()", .{}) orelse return error.MissingDatabase;
        defer row.deinit() catch {};
        if (!std.mem.eql(u8, try row.get([]const u8, 0), "zig_test")) return error.UnsafeTestDatabase;
    }
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    _ = try pool.exec(@embedFile("migration_0079_access_records"), .{});
    try @import("../projection/postgres_profile_store.zig").createTestTable(pool);
    try @import("../account/postgres_availability_store.zig").createTestTable(pool);
    try @import("../identity/postgres_actor_identity_store.zig").createTestTable(pool);
    try @import("../identity/postgres_actor_identity_store.zig").insertTestIdentity(pool, "did:plc:early", "early.example", "Early", "https://cdn.example/early.jpg");

    const good = "at://did:plc:artist/diamonds.whereditgo.bazaar.catalog.item/3rise";
    const shop = "did:web:shop.example";
    const Receipt = struct { owner: []const u8, rkey: []const u8, json: []const u8 };
    const receipts = [_]Receipt{
        .{ .owner = "did:plc:early", .rkey = "3a", .json = "{\"storefrontDid\":\"did:web:shop.example\",\"purchasedAt\":\"2026-12-01T00:00:00Z\",\"purchasedGood\":{\"uri\":\"" ++ good ++ "\"},\"grantedItems\":[]}" },
        // bought the tape the single comes in
        .{ .owner = "did:plc:late", .rkey = "3b", .json = "{\"storefrontDid\":\"did:web:shop.example\",\"purchasedAt\":\"2026-12-10T00:00:00Z\",\"purchasedGood\":{\"uri\":\"at://did:plc:artist/diamonds.whereditgo.bazaar.catalog.product/3tape\"},\"grantedItems\":[{\"uri\":\"" ++ good ++ "\",\"cid\":\"c\"}]}" },
        // a signature that won't check out
        .{ .owner = "did:plc:forged", .rkey = "3c", .json = "{\"storefrontDid\":\"did:web:shop.example\",\"purchasedAt\":\"2026-12-11T00:00:00Z\",\"purchasedGood\":{\"uri\":\"" ++ good ++ "\"},\"grantedItems\":[]}" },
        .{ .owner = "did:plc:offline", .rkey = "3d", .json = "{\"storefrontDid\":\"did:web:shop.example\",\"purchasedAt\":\"2026-12-12T00:00:00Z\",\"purchasedGood\":{\"uri\":\"" ++ good ++ "\"},\"grantedItems\":[]}" },
        // another store's receipt, another good, a suspended account
        .{ .owner = "did:plc:elsewhere", .rkey = "3e", .json = "{\"storefrontDid\":\"did:web:other.example\",\"purchasedAt\":\"2026-12-13T00:00:00Z\",\"purchasedGood\":{\"uri\":\"" ++ good ++ "\"},\"grantedItems\":[]}" },
        .{ .owner = "did:plc:otherthing", .rkey = "3f", .json = "{\"storefrontDid\":\"did:web:shop.example\",\"purchasedAt\":\"2026-12-14T00:00:00Z\",\"purchasedGood\":{\"uri\":\"at://did:plc:artist/diamonds.whereditgo.bazaar.catalog.item/3else\"},\"grantedItems\":\"nope\"}" },
        .{ .owner = "did:plc:suspended", .rkey = "3g", .json = "{\"storefrontDid\":\"did:web:shop.example\",\"purchasedAt\":\"2026-12-15T00:00:00Z\",\"purchasedGood\":{\"uri\":\"" ++ good ++ "\"},\"grantedItems\":[]}" },
    };
    // copied in list order, so later entries are newer
    for (receipts, 1..) |receipt, seen| _ = try pool.exec(
        \\INSERT INTO plyr_index.access_records (owner_did, collection, rkey, record_cid, record_json, deleted, commit_rev, indexed_at_us)
        \\VALUES ($1, $2, $3, 'bafy', $4, false, '3m0000000001', $5)
    , .{ receipt.owner, bazaar.receipt_collection, receipt.rkey, receipt.json, @as(i64, @intCast(seen)) });
    _ = try pool.exec(
        \\INSERT INTO plyr_index.account_availability VALUES
        \\  ('did:plc:suspended', false, 'suspended', 'current_pds', NULL, NULL, 'https://pds.example', 1000)
    , .{});

    var arena = std.heap.ArenaAllocator.init(allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const rule: policy.Receipt = .{ .format = bazaar.receipt_collection, .issuer = shop, .good = good };
    var fake: Fake = .{
        .policies = &.{.{ .uri = "at://did:plc:artist/fm.plyr.policy/1", .spaces = &.{test_space}, .rule = .{ .receipt = rule } }},
        .verified = &.{ "did:plc:early", "did:plc:late" },
    };
    const page = try list(a, .{
        .pool = pool,
        .policies = fake.source(),
        .evidence = fake.evidence(),
        .policy_collection = "fm.plyr.policy",
        .space_type = "fm.plyr.audio",
        .profile_collection = "fm.plyr.actor.profile",
    }, "did:plc:artist", test_space);
    try std.testing.expectEqual(@as(usize, 2), page.data.len);
    try std.testing.expectEqualStrings("did:plc:late", page.data[0].did);
    try std.testing.expect(page.data[0].profile == null);
    try std.testing.expectEqualStrings("did:plc:early", page.data[1].did);
    try std.testing.expectEqualStrings("early.example", page.data[1].profile.?.handle);
    try std.testing.expectEqualStrings("https://cdn.example/early.jpg", page.data[1].profile.?.avatar_url.?);
    // forged, offline, late and early were checked; the rest never reached the verifier
    try std.testing.expectEqual(@as(usize, 4), fake.checks);
    try std.testing.expectEqual(@as(usize, 1), page.goods.len);
    try std.testing.expectEqualStrings(good, page.goods[0].good);

    // a space no receipt rule opens lists nobody and checks nothing
    fake.checks = 0;
    const none = try list(a, .{
        .pool = pool,
        .policies = fake.source(),
        .evidence = fake.evidence(),
        .policy_collection = "fm.plyr.policy",
        .space_type = "fm.plyr.audio",
        .profile_collection = "fm.plyr.actor.profile",
    }, "did:plc:artist", other_space);
    try std.testing.expectEqual(@as(usize, 0), none.data.len);
    try std.testing.expectEqual(@as(usize, 0), fake.checks);
    // out of time: stop checking instead of failing every remaining receipt
    fake.checks = 0;
    fake.out_of_time = true;
    const cut = try list(a, .{
        .pool = pool,
        .policies = fake.source(),
        .evidence = fake.evidence(),
        .policy_collection = "fm.plyr.policy",
        .space_type = "fm.plyr.audio",
        .profile_collection = "fm.plyr.actor.profile",
    }, "did:plc:artist", test_space);
    try std.testing.expectEqual(@as(usize, 0), cut.data.len);
    try std.testing.expectEqual(@as(usize, 2), fake.checks);
}
