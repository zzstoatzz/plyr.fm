//! bazaar (bazaar.whereditgo.diamonds) receipts.
//!
//! bazaar writes `diamonds.whereditgo.bazaar.purchase.receipt` records into the
//! buyer's repo, signed by the storefront. A receipt counts when the storefront
//! the artist named signed it, for the product the artist named, to the reader.
//!
//! The signature covers seven fields joined by ":" (purchasedAt, payment.ref,
//! purchasedGood.uri, listing.cid, buyer DID, licenseGrant.cid, and a digest of
//! grantedItems), as UTF-8, with ECDSA over SHA-256 and a base64url r||s
//! signature. The digest is the base64url (unpadded) SHA-256 of one
//! `uri|cid` line per granted item, joined by "\n". bazaar's runbook says
//! ES256K and CIDs sorted; its live key is P-256 and its receipts hash items
//! in uri order, so both curves are accepted and the digest is taken in the
//! order the receipt lists them, then by uri. The fixture is a real receipt.
//!
//! The artist may name a product (an album) or one item in it (a track, which
//! bazaar can also sell alone). A receipt counts for an item when it bought
//! that item or granted it with a product, so a track opens for people who
//! bought the single or the whole album; grantedItems is signed, so it decides.
//!
//! Only signed fields decide. `pricePaid`, `payment.processor`, `merchantDid`
//! and `listing.uri` are not signed and are ignored; a $0 gift is a receipt.
//! Keys come from the storefront's DID document; a key marked `revoked`
//! still vouches for receipts dated before its `revokedAt`.

const std = @import("std");
const zat = @import("zat");
const policy = @import("policy.zig");
const providers = @import("providers.zig");

pub const id = "bazaar";
pub const receipt_collection = "diamonds.whereditgo.bazaar.purchase.receipt";

pub const verifier: providers.Verifier = .{ .id = id, .format = receipt_collection, .holds_fn = holds, .storefront_fn = isStorefront };

/// Can `document` sign bazaar receipts as `did`: its own document, with a
/// live key it controls? What a seller's bazaar web address must lead to.
fn isStorefront(a: std.mem.Allocator, document: std.json.Value, did: []const u8) bool {
    if (!eql(string(document, "id"), did)) return false;
    const methods = field(document, "verificationMethod") orelse return false;
    if (methods != .array) return false;
    for (methods.array.items) |method| {
        if (!eql(string(method, "controller"), did)) continue;
        const revoked = field(method, "revoked");
        if (revoked != null and !(revoked.? == .bool and !revoked.?.bool)) continue;
        if (publicKey(a, string(method, "publicKeyMultibase") orelse continue) != null) return true;
    }
    return false;
}

fn holds(a: std.mem.Allocator, records: providers.Records, reader: []const u8, receipt: policy.Receipt) anyerror!bool {
    var document: ?std.json.Value = null;
    var candidates: std.ArrayList(std.json.Value) = .empty;
    for (try records.list(a, reader, receipt_collection)) |item| {
        const value = field(item, "value") orelse continue;
        // unsigned, so only a filter: the storefront's own key decides below
        if (!eql(string(value, "storefrontDid"), receipt.issuer)) continue;
        if (!buys(value, receipt.good)) continue;
        if (document == null) document = (try records.document(a, receipt.issuer)) orelse return false;
        if (try signed(a, document.?, receipt.issuer, value, reader)) return true;
        try candidates.append(a, value);
    }
    if (candidates.items.len == 0) return false;
    // a kept document may predate a key change: read it again once, for this check only
    // a receipt the store's key doesn't vouch for stays a no, even when the store can't be reached
    const fresh = (records.fresh(a, receipt.issuer) catch |err| switch (err) {
        error.OutOfMemory => return err,
        else => return false,
    }) orelse return false;
    for (candidates.items) |value| if (try signed(a, fresh, receipt.issuer, value, reader)) return true;
    return false;
}

/// did this receipt buy `wanted` outright, or grant it as part of what it bought?
fn buys(value: std.json.Value, wanted: []const u8) bool {
    if (eql(string(field(value, "purchasedGood") orelse return false, "uri"), wanted)) return true;
    const items = field(value, "grantedItems") orelse return false;
    if (items != .array) return false;
    for (items.array.items) |item| if (eql(string(item, "uri"), wanted)) return true;
    return false;
}

/// Is `value` a receipt to `buyer` signed by a live key of `storefront`?
pub fn signed(a: std.mem.Allocator, document: std.json.Value, storefront: []const u8, value: std.json.Value, buyer: []const u8) !bool {
    if (!eql(string(document, "id"), storefront)) return false;
    const purchased_at = string(value, "purchasedAt") orelse return false;
    const signature_text = string(value, "storefrontSig") orelse return false;
    var signature: [64]u8 = undefined;
    const decoder = std.base64.url_safe_no_pad.Decoder;
    if ((decoder.calcSizeForSlice(signature_text) catch return false) != signature.len) return false;
    decoder.decode(&signature, signature_text) catch return false;

    const items = (field(value, "grantedItems") orelse return false);
    if (items != .array) return false;
    const listed = (try itemsDigest(a, items.array.items, false)) orelse return false;
    const by_uri = (try itemsDigest(a, items.array.items, true)) orelse return false;

    const methods = field(document, "verificationMethod") orelse return false;
    if (methods != .array) return false;
    const kid = string(value, "kid");
    for (methods.array.items) |method| {
        const method_id = string(method, "id") orelse continue;
        if (kid) |wanted| {
            if (!(method_id.len == storefront.len + 1 + wanted.len and std.mem.startsWith(u8, method_id, storefront) and
                method_id[storefront.len] == '#' and std.mem.endsWith(u8, method_id, wanted))) continue;
        }
        if (!eql(string(method, "controller"), storefront)) continue;
        if (!vouchesAt(method, purchased_at)) continue;
        const key = publicKey(a, string(method, "publicKeyMultibase") orelse continue) orelse continue;
        for ([_][]const u8{ listed, by_uri }) |digest| {
            const message = try payload(a, value, buyer, digest) orelse return false;
            zat.jwt.verifyJose(key.algorithm, message, &signature, key.raw) catch continue;
            return true;
        }
    }
    return false;
}

/// The seven signed fields, joined by ":".
pub fn payload(a: std.mem.Allocator, value: std.json.Value, buyer: []const u8, digest: []const u8) !?[]const u8 {
    const parts = [_][]const u8{
        string(value, "purchasedAt") orelse return null,
        string(field(value, "payment") orelse return null, "ref") orelse return null,
        string(field(value, "purchasedGood") orelse return null, "uri") orelse return null,
        string(field(value, "listing") orelse return null, "cid") orelse return null,
        buyer,
        string(field(value, "licenseGrant") orelse return null, "cid") orelse return null,
        digest,
    };
    return try std.mem.join(a, ":", &parts);
}

/// base64url SHA-256 of one `uri|cid` line per item, in the listed order or by uri
pub fn itemsDigest(a: std.mem.Allocator, items: []const std.json.Value, sort_by_uri: bool) !?[]const u8 {
    const lines = try a.alloc([]const u8, items.len);
    for (items, lines) |item, *line| {
        line.* = try std.fmt.allocPrint(a, "{s}|{s}", .{ string(item, "uri") orelse return null, string(item, "cid") orelse return null });
    }
    if (sort_by_uri) std.mem.sort([]const u8, lines, {}, lessThan);
    var hash: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(try std.mem.join(a, "\n", lines), &hash, .{});
    const out = try a.alloc(u8, std.base64.url_safe_no_pad.Encoder.calcSize(hash.len));
    return std.base64.url_safe_no_pad.Encoder.encode(out, &hash);
}

/// a key vouches for a receipt unless it was revoked at or before `purchased_at`
fn vouchesAt(method: std.json.Value, purchased_at: []const u8) bool {
    const revoked = field(method, "revoked") orelse return true;
    if (revoked != .bool or !revoked.bool) return revoked == .bool;
    const revoked_at = string(method, "revokedAt") orelse return false;
    // both RFC 3339 UTC in the same shape, so they compare as text
    if (revoked_at.len != purchased_at.len or revoked_at[revoked_at.len - 1] != 'Z' or purchased_at[purchased_at.len - 1] != 'Z') return false;
    return std.mem.order(u8, purchased_at, revoked_at) == .lt;
}

const Key = struct { algorithm: zat.jwt.Algorithm, raw: []const u8 };

fn publicKey(a: std.mem.Allocator, multibase: []const u8) ?Key {
    const bytes = zat.multibase.decode(a, multibase) catch return null;
    const key = zat.multicodec.parsePublicKey(bytes) catch return null;
    return .{ .algorithm = switch (key.key_type) {
        .p256 => .ES256,
        .secp256k1 => .ES256K,
    }, .raw = key.raw };
}

fn lessThan(_: void, left: []const u8, right: []const u8) bool {
    return std.mem.order(u8, left, right) == .lt;
}

fn field(value: std.json.Value, key: []const u8) ?std.json.Value {
    return if (value == .object) value.object.get(key) else null;
}

fn string(value: std.json.Value, key: []const u8) ?[]const u8 {
    const entry = field(value, key) orelse return null;
    return if (entry == .string) entry.string else null;
}

fn eql(text: ?[]const u8, expected: []const u8) bool {
    return if (text) |t| std.mem.eql(u8, t, expected) else false;
}

// --- tests -----------------------------------------------------------------

pub const fixture_json = @embedFile("fixtures/bazaar.json");

const Fixture = struct {
    buyer: []const u8,
    document: std.json.Value,
    receipt: std.json.Value,

    fn load(a: std.mem.Allocator) !Fixture {
        const root = try std.json.parseFromSliceLeaky(std.json.Value, a, fixture_json, .{});
        return .{ .buyer = string(root, "buyer").?, .document = field(root, "document").?, .receipt = field(root, "receipt").? };
    }
};

const shop = "did:web:bazaar.whereditgo.diamonds";
const rx_tapes = "at://did:plc:t44345nyd7jmxfs5hxs4doch/diamonds.whereditgo.bazaar.catalog.product/3mvencome4c2d";

test "a real bazaar receipt verifies, and only for its buyer" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const fixture = try Fixture.load(a);
    const value = field(fixture.receipt, "value").?;
    try std.testing.expect(try signed(a, fixture.document, shop, value, fixture.buyer));
    try std.testing.expect(!try signed(a, fixture.document, shop, value, "did:plc:t44345nyd7jmxfs5hxs4doch"));
    // another storefront's document, even one carrying the same key, isn't this one
    try std.testing.expect(!try signed(a, fixture.document, "did:web:shop.example", value, fixture.buyer));
}

test "changing any signed field breaks a bazaar receipt; unsigned fields don't matter" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const fixture = try Fixture.load(a);
    const original = field(fixture.receipt, "value").?;
    const edits = [_]struct { path: []const []const u8, text: []const u8, still_signed: bool }{
        .{ .path = &.{"purchasedAt"}, .text = "2026-11-25T23:22:14.508Z", .still_signed = false },
        .{ .path = &.{ "payment", "ref" }, .text = "gift_other", .still_signed = false },
        .{ .path = &.{ "purchasedGood", "uri" }, .text = "at://did:plc:t44345nyd7jmxfs5hxs4doch/diamonds.whereditgo.bazaar.catalog.product/3other", .still_signed = false },
        .{ .path = &.{ "listing", "cid" }, .text = "bafyreih4j7bm4ulcwuo4rvticep2w6nhyivcoezsk4tgpqp7mtlivpdbpe", .still_signed = false },
        .{ .path = &.{ "licenseGrant", "cid" }, .text = "bafyreih4j7bm4ulcwuo4rvticep2w6nhyivcoezsk4tgpqp7mtlivpdbpe", .still_signed = false },
        .{ .path = &.{"storefrontSig"}, .text = "1WvQ3xj7FJK9eU4_mb7gdIPOj-aOKDLpI5FigCfNT2gnbt41OJthQtWK0ln_wRu8axWQMjX2sL_k_4dlv5rdWw", .still_signed = false },
        .{ .path = &.{"kid"}, .text = "storefront-key-2025-01-01", .still_signed = false },
        .{ .path = &.{ "payment", "processor" }, .text = "stripe", .still_signed = true },
        .{ .path = &.{"merchantDid"}, .text = "did:plc:mallory", .still_signed = true },
        .{ .path = &.{ "listing", "uri" }, .text = "at://did:plc:mallory/diamonds.whereditgo.bazaar.catalog.listing/3x", .still_signed = true },
    };
    for (edits) |edit| {
        var value = try std.json.parseFromSliceLeaky(std.json.Value, a, try std.json.Stringify.valueAlloc(a, original, .{}), .{});
        var target = &value.object;
        for (edit.path[0 .. edit.path.len - 1]) |key| target = &target.getPtr(key).?.object;
        try target.put(a, edit.path[edit.path.len - 1], .{ .string = edit.text });
        std.testing.expectEqual(edit.still_signed, try signed(a, fixture.document, shop, value, fixture.buyer)) catch |err| {
            std.debug.print("edit {s}\n", .{edit.path[edit.path.len - 1]});
            return err;
        };
    }
    // a dropped granted item changes the digest
    const value = try std.json.parseFromSliceLeaky(std.json.Value, a, try std.json.Stringify.valueAlloc(a, original, .{}), .{});
    _ = value.object.getPtr("grantedItems").?.array.pop();
    try std.testing.expect(!try signed(a, fixture.document, shop, value, fixture.buyer));
}

test "a revoked storefront key vouches only for receipts dated before it was revoked" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const fixture = try Fixture.load(a);
    const value = field(fixture.receipt, "value").?;
    const method = &field(fixture.document, "verificationMethod").?.array.items[0].object;
    try method.put(a, "revoked", .{ .bool = true });
    try std.testing.expect(!try signed(a, fixture.document, shop, value, fixture.buyer));
    try method.put(a, "revokedAt", .{ .string = "2026-11-26T23:22:14.508Z" });
    try std.testing.expect(!try signed(a, fixture.document, shop, value, fixture.buyer));
    try method.put(a, "revokedAt", .{ .string = "2026-11-27T00:00:00.000Z" });
    try std.testing.expect(try signed(a, fixture.document, shop, value, fixture.buyer));
    try method.put(a, "revokedAt", .{ .string = "2026-11-27" });
    try std.testing.expect(!try signed(a, fixture.document, shop, value, fixture.buyer));
}

const FixtureRecords = struct {
    fixture: Fixture,
    lists: usize = 0,
    documents: usize = 0,
    fresh_reads: usize = 0,
    /// what the storefront publishes now, when its kept document is older
    rotated: ?std.json.Value = null,
    kept: ?std.json.Value = null,

    fn port(self: *FixtureRecords) providers.Records {
        return .{ .context = self, .list_fn = list, .get_fn = get, .document_fn = document, .fresh_fn = fresh };
    }
    fn fresh(context: *anyopaque, a: std.mem.Allocator, did: []const u8) anyerror!?std.json.Value {
        const self: *FixtureRecords = @ptrCast(@alignCast(context));
        self.fresh_reads += 1;
        return if (self.rotated) |now| now else document(context, a, did);
    }
    fn list(context: *anyopaque, a: std.mem.Allocator, repo: []const u8, collection: []const u8) anyerror![]const std.json.Value {
        const self: *FixtureRecords = @ptrCast(@alignCast(context));
        self.lists += 1;
        try std.testing.expectEqualStrings(receipt_collection, collection);
        if (!std.mem.eql(u8, repo, self.fixture.buyer)) return &.{};
        return a.dupe(std.json.Value, &.{self.fixture.receipt});
    }
    fn get(_: *anyopaque, _: std.mem.Allocator, _: []const u8) anyerror!?std.json.Value {
        return error.Unexpected;
    }
    fn document(context: *anyopaque, _: std.mem.Allocator, did: []const u8) anyerror!?std.json.Value {
        const self: *FixtureRecords = @ptrCast(@alignCast(context));
        self.documents += 1;
        if (!std.mem.eql(u8, did, shop)) return null;
        return self.kept orelse self.fixture.document;
    }
};

test "the bazaar verifier finds the buyer's receipt for the product the artist named" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var records: FixtureRecords = .{ .fixture = try Fixture.load(a) };
    const named: policy.Receipt = .{ .format = receipt_collection, .issuer = shop, .good = rx_tapes };
    try std.testing.expect(try verifier.holds_fn(a, records.port(), records.fixture.buyer, named));
    try std.testing.expect(!try verifier.holds_fn(a, records.port(), "did:plc:stranger", named));
    var other_product = named;
    other_product.good = "at://did:plc:t44345nyd7jmxfs5hxs4doch/diamonds.whereditgo.bazaar.catalog.product/3other";
    try std.testing.expect(!try verifier.holds_fn(a, records.port(), records.fixture.buyer, other_product));
    var other_shop = named;
    other_shop.issuer = "did:web:shop.example";
    try std.testing.expect(!try verifier.holds_fn(a, records.port(), records.fixture.buyer, other_shop));
    // the storefront's document is read only when a candidate receipt exists
    try std.testing.expectEqual(@as(usize, 1), records.documents);
}

test "a track sold alone opens for buyers of its album too: an item counts when the receipt granted it" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var records: FixtureRecords = .{ .fixture = try Fixture.load(a) };
    // shadow flex manifesto, one of the items the RX TAPES receipt grants
    const single: policy.Receipt = .{ .format = receipt_collection, .issuer = shop, .good = "at://did:plc:t44345nyd7jmxfs5hxs4doch/diamonds.whereditgo.bazaar.catalog.item/3mveneclmhk2a" };
    try std.testing.expect(try verifier.holds_fn(a, records.port(), records.fixture.buyer, single));
    try std.testing.expect(!try verifier.holds_fn(a, records.port(), "did:plc:stranger", single));
    var not_granted = single;
    not_granted.good = "at://did:plc:t44345nyd7jmxfs5hxs4doch/diamonds.whereditgo.bazaar.catalog.item/3mveni3zmbw2e";
    try std.testing.expect(!try verifier.holds_fn(a, records.port(), records.fixture.buyer, not_granted));
    // a granted item list someone edited no longer matches the signature
    const original = field(records.fixture.receipt, "value").?;
    var forged = try std.json.parseFromSliceLeaky(std.json.Value, a, try std.json.Stringify.valueAlloc(a, original, .{}), .{});
    try forged.object.getPtr("grantedItems").?.array.append(.{ .object = blk: {
        var item: std.json.ObjectMap = .empty;
        try item.put(a, "uri", .{ .string = not_granted.good });
        try item.put(a, "cid", .{ .string = "bafyreifkcz6kqnozs63awyyo2n5d3s75sfy6iqrfcaazpfz7nsz2vblxta" });
        break :blk item;
    } });
    try std.testing.expect(!try signed(a, records.fixture.document, shop, forged, records.fixture.buyer));
}

test "a bazaar storefront is a DID document with a live key it controls" {
    const a = std.testing.allocator;
    var arena = std.heap.ArenaAllocator.init(a);
    defer arena.deinit();
    const fixture = try std.json.parseFromSliceLeaky(std.json.Value, arena.allocator(), fixture_json, .{});
    const document = fixture.object.get("document").?;
    try std.testing.expect(isStorefront(arena.allocator(), document, shop));
    // the address must be the document's own DID
    try std.testing.expect(!isStorefront(arena.allocator(), document, "did:web:shop.example"));
    // a page that isn't a store: a DID document with no keys
    const bare = try std.json.parseFromSliceLeaky(std.json.Value, arena.allocator(), "{\"id\":\"did:web:shop.example\"}", .{});
    try std.testing.expect(!isStorefront(arena.allocator(), bare, "did:web:shop.example"));
    const revoked = try std.json.parseFromSliceLeaky(std.json.Value, arena.allocator(),
        \\{"id":"did:web:shop.example","verificationMethod":[{"id":"did:web:shop.example#k","controller":"did:web:shop.example","revoked":true,"publicKeyMultibase":"zDnaexqVcfUB2KLhf1htc8KKKiYjZLtLdjXEevW8unvAVDvKp"}]}
    , .{});
    try std.testing.expect(!isStorefront(arena.allocator(), revoked, "did:web:shop.example"));
}

test "a kept storefront document that predates a key change is read again once, for the receipt that failed it" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var records: FixtureRecords = .{ .fixture = try Fixture.load(a) };
    // the kept copy names a key the storefront has since replaced
    const old = try std.json.parseFromSliceLeaky(std.json.Value, a, try std.json.Stringify.valueAlloc(a, records.fixture.document, .{}), .{});
    try field(old, "verificationMethod").?.array.items[0].object.put(a, "publicKeyMultibase", .{ .string = "zDnaerDaTF5BXEavCrfRZEk316dpbLsfPDZ3WJ5hRTPFU2169" });
    records.kept = old;
    records.rotated = records.fixture.document;
    const named: policy.Receipt = .{ .format = receipt_collection, .issuer = shop, .good = rx_tapes };
    try std.testing.expect(try verifier.holds_fn(a, records.port(), records.fixture.buyer, named));
    try std.testing.expectEqual(@as(usize, 1), records.fresh_reads);
    // someone without a receipt for it costs no read of the storefront at all
    try std.testing.expect(!try verifier.holds_fn(a, records.port(), "did:plc:stranger", named));
    try std.testing.expectEqual(@as(usize, 1), records.fresh_reads);
    try std.testing.expectEqual(@as(usize, 1), records.documents);
}
