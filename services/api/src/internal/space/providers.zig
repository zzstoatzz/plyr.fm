//! Storefront receipt providers.
//!
//! An artist can open a space to anyone holding a receipt from an outside
//! storefront (a receipt policy, `{namespace}.unspecced.receipt`). Each kind of storefront plyr accepts is
//! one `Verifier`, written and reviewed in this repo: that review is the
//! vetting. A verifier is compiled in, switched on by `RECEIPT_PROVIDERS`,
//! and while a provider is piloted only artists in `RECEIPT_ARTISTS` can use
//! it. plyr honors what a provider's records say and never makes up for what
//! they leave out.

const std = @import("std");
const zat = @import("zat");
const policy = @import("policy.zig");
const bazaar = @import("bazaar.zig");

/// What a verifier may read: public records, from whichever repo holds them.
pub const Records = struct {
    context: *anyopaque,
    list_fn: *const fn (*anyopaque, std.mem.Allocator, []const u8, []const u8) anyerror![]const std.json.Value,
    get_fn: *const fn (*anyopaque, std.mem.Allocator, []const u8) anyerror!?std.json.Value,
    document_fn: *const fn (*anyopaque, std.mem.Allocator, []const u8) anyerror!?std.json.Value,
    /// the document read again from its owner, past any kept copy; null
    /// when `document_fn` keeps nothing
    fresh_fn: ?*const fn (*anyopaque, std.mem.Allocator, []const u8) anyerror!?std.json.Value = null,

    /// every `{uri, cid, value}` in `repo`'s `collection`, within the read budget
    pub fn list(self: Records, a: std.mem.Allocator, repo: []const u8, collection: []const u8) ![]const std.json.Value {
        return self.list_fn(self.context, a, repo, collection);
    }

    /// one `{uri, cid, value}` by at-uri, or null when it doesn't exist
    pub fn get(self: Records, a: std.mem.Allocator, uri: []const u8) !?std.json.Value {
        return self.get_fn(self.context, a, uri);
    }

    /// a DID's document as its owner publishes it (did:web's did.json, PLC's
    /// copy for did:plc), with fields atproto doesn't use, or null when none
    pub fn document(self: Records, a: std.mem.Allocator, did: []const u8) !?std.json.Value {
        return self.document_fn(self.context, a, did);
    }

    /// `document` read again past what's kept, after a kept one failed a
    /// signature; null when nothing is kept, so there is nothing fresher
    pub fn fresh(self: Records, a: std.mem.Allocator, did: []const u8) !?std.json.Value {
        const read = self.fresh_fn orelse return null;
        return read(self.context, a, did);
    }
};

/// One receipt format's check: does `reader` hold a receipt signed by
/// `receipt.issuer` that covers `receipt.good`? An error means it could not tell.
pub const Verifier = struct {
    /// the short name `RECEIPT_PROVIDERS` switches it on by
    id: []const u8,
    /// the receipt record type it reads, which rules name as their `format`
    format: []const u8,
    holds_fn: *const fn (std.mem.Allocator, Records, []const u8, policy.Receipt) anyerror!bool,
    /// for formats signed by a seller's own storefront DID: is this DID
    /// document one that can sign them? Lets an artist's typo show up when
    /// they connect, not as receipts that never count.
    storefront_fn: ?*const fn (std.mem.Allocator, std.json.Value, []const u8) bool = null,
};

pub const StorefrontCheck = enum { store, not_a_store, unreachable_address, unknown_provider };

/// Is `did` a storefront that can sign `provider`'s receipts?
pub fn checkStorefront(a: std.mem.Allocator, verifiers: []const Verifier, records: Records, provider: []const u8, did: []const u8) !StorefrontCheck {
    for (verifiers) |verifier| {
        if (!std.mem.eql(u8, verifier.id, provider)) continue;
        const check = verifier.storefront_fn orelse return .unknown_provider;
        const document = records.document(a, did) catch |err| switch (err) {
            error.OutOfMemory => return err,
            // HTML or anything else that isn't a DID document is not a store
            error.InvalidDidDocument, error.SyntaxError, error.UnexpectedToken, error.UnexpectedEndOfInput => return .not_a_store,
            error.InvalidIdentity => return .not_a_store,
            else => return .unreachable_address,
        } orelse return .not_a_store;
        return if (check(a, document, did)) .store else .not_a_store;
    }
    return .unknown_provider;
}

/// The verifiers plyr ships. Each still needs `RECEIPT_PROVIDERS` to run.
pub const builtin = [_]Verifier{bazaar.verifier};

pub const Artists = union(enum) {
    nobody,
    everyone,
    listed: []const []const u8,
};

pub const Config = struct {
    /// provider ids switched on
    enabled: []const []const u8 = &.{},
    /// whose policies may use receipt rules
    artists: Artists = .nobody,

    /// `RECEIPT_PROVIDERS` (comma-separated ids) and `RECEIPT_ARTISTS`
    /// (comma-separated DIDs, or `*` for everyone). Unset means none.
    pub fn fromEnv(a: std.mem.Allocator) !Config {
        return parse(a, getenv("RECEIPT_PROVIDERS"), getenv("RECEIPT_ARTISTS"));
    }

    pub fn parse(a: std.mem.Allocator, providers: ?[]const u8, artists: ?[]const u8) !Config {
        var config: Config = .{};
        if (providers) |text| {
            var ids: std.ArrayList([]const u8) = .empty;
            var parts = std.mem.splitScalar(u8, text, ',');
            while (parts.next()) |part| {
                const id = std.mem.trim(u8, part, " ");
                if (id.len == 0) continue;
                if (!policy.validProvider(id)) return error.InvalidReceiptConfig;
                try ids.append(a, id);
            }
            config.enabled = try ids.toOwnedSlice(a);
        }
        if (artists) |text| {
            const trimmed = std.mem.trim(u8, text, " ");
            if (std.mem.eql(u8, trimmed, "*")) {
                config.artists = .everyone;
            } else {
                var dids: std.ArrayList([]const u8) = .empty;
                var parts = std.mem.splitScalar(u8, trimmed, ',');
                while (parts.next()) |part| {
                    const did = std.mem.trim(u8, part, " ");
                    if (did.len == 0) continue;
                    if (zat.Did.parse(did) == null) return error.InvalidReceiptConfig;
                    try dids.append(a, did);
                }
                if (dids.items.len > 0) config.artists = .{ .listed = try dids.toOwnedSlice(a) };
            }
        }
        return config;
    }

    pub fn allowsArtist(self: Config, authority: []const u8) bool {
        return switch (self.artists) {
            .nobody => false,
            .everyone => true,
            .listed => |dids| contains(dids, authority),
        };
    }
};

/// Does `reader` hold a receipt `receipt` accepts, in a space `authority` owns?
/// A provider that is off, unknown, or not open to this artist accepts nothing.
pub fn holds(a: std.mem.Allocator, verifiers: []const Verifier, config: Config, records: Records, reader: []const u8, authority: []const u8, receipt: policy.Receipt) !bool {
    if (!config.allowsArtist(authority)) return false;
    for (verifiers) |verifier| {
        // a legacy rule names the verifier id where the format goes; see policy.parseReceipt
        if (!std.mem.eql(u8, verifier.format, receipt.format) and !std.mem.eql(u8, verifier.id, receipt.format)) continue;
        if (!contains(config.enabled, verifier.id)) return false;
        return verifier.holds_fn(a, records, reader, receipt);
    }
    return false;
}

/// The providers `artist` can sell through: switched on, with a verifier,
/// and open to them. What the app offers when they choose who can listen.
pub fn openTo(a: std.mem.Allocator, verifiers: []const Verifier, config: Config, artist: []const u8) ![]const []const u8 {
    if (!config.allowsArtist(artist)) return &.{};
    var open: std.ArrayList([]const u8) = .empty;
    for (config.enabled) |id| {
        for (verifiers) |verifier| if (std.mem.eql(u8, verifier.id, id)) {
            try open.append(a, verifier.id);
            break;
        };
    }
    return open.toOwnedSlice(a);
}

fn contains(list: []const []const u8, item: []const u8) bool {
    for (list) |entry| if (std.mem.eql(u8, entry, item)) return true;
    return false;
}

fn getenv(name: [*:0]const u8) ?[]const u8 {
    const value = std.c.getenv(name) orelse return null;
    return std.mem.span(value);
}

// --- tests -----------------------------------------------------------------

const NoRecords = struct {
    fn port() Records {
        return .{ .context = @ptrCast(@constCast(&{})), .list_fn = list, .get_fn = get, .document_fn = get };
    }
    fn list(_: *anyopaque, _: std.mem.Allocator, _: []const u8, _: []const u8) anyerror![]const std.json.Value {
        return &.{};
    }
    fn get(_: *anyopaque, _: std.mem.Allocator, _: []const u8) anyerror!?std.json.Value {
        return null;
    }
};

fn alwaysHolds(_: std.mem.Allocator, _: Records, reader: []const u8, _: policy.Receipt) anyerror!bool {
    return std.mem.eql(u8, reader, "did:plc:buyer");
}

const test_verifiers = [_]Verifier{.{ .id = "shop", .format = "com.example.receipt", .holds_fn = alwaysHolds }};
const shop_receipt: policy.Receipt = .{ .format = "com.example.receipt", .issuer = "did:web:shop.example", .good = "at://did:plc:artist/com.example.product/3rx" };

test "a receipt counts only for a provider that is on, for an artist it is open to" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const records = NoRecords.port();
    const piloted = try Config.parse(a, "shop", "did:plc:artist");
    try std.testing.expect(try holds(a, &test_verifiers, piloted, records, "did:plc:buyer", "did:plc:artist", shop_receipt));
    try std.testing.expect(!try holds(a, &test_verifiers, piloted, records, "did:plc:stranger", "did:plc:artist", shop_receipt));
    // another artist, a provider left off, an unknown provider, nobody configured
    try std.testing.expect(!try holds(a, &test_verifiers, piloted, records, "did:plc:buyer", "did:plc:other", shop_receipt));
    try std.testing.expect(!try holds(a, &test_verifiers, try Config.parse(a, null, "did:plc:artist"), records, "did:plc:buyer", "did:plc:artist", shop_receipt));
    var unknown = shop_receipt;
    unknown.format = "com.example.other";
    try std.testing.expect(!try holds(a, &test_verifiers, try Config.parse(a, "shop,elsewhere", "*"), records, "did:plc:buyer", "did:plc:artist", unknown));
    try std.testing.expect(!try holds(a, &test_verifiers, .{}, records, "did:plc:buyer", "did:plc:artist", shop_receipt));
    try std.testing.expect(try holds(a, &test_verifiers, try Config.parse(a, "shop", "*"), records, "did:plc:buyer", "did:plc:other", shop_receipt));
    // a rule from before 2026-12-10 names the verifier id instead of its format
    var legacy = shop_receipt;
    legacy.format = "shop";
    try std.testing.expect(try holds(a, &test_verifiers, piloted, records, "did:plc:buyer", "did:plc:artist", legacy));
}

test "an artist is offered only the providers that would count for them" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const piloted = try Config.parse(a, "shop,elsewhere", "did:plc:artist");
    const open = try openTo(a, &test_verifiers, piloted, "did:plc:artist");
    try std.testing.expectEqual(@as(usize, 1), open.len);
    try std.testing.expectEqualStrings("shop", open[0]);
    try std.testing.expectEqual(@as(usize, 0), (try openTo(a, &test_verifiers, piloted, "did:plc:other")).len);
    try std.testing.expectEqual(@as(usize, 0), (try openTo(a, &test_verifiers, .{}, "did:plc:artist")).len);
}

test "bazaar is the one receipt verifier plyr ships" {
    try std.testing.expectEqual(@as(usize, 1), builtin.len);
    try std.testing.expectEqualStrings("bazaar", builtin[0].id);
    try std.testing.expectEqualStrings("diamonds.whereditgo.bazaar.purchase.receipt", builtin[0].format);
    try std.testing.expect(policy.validProvider(builtin[0].id));
}

test {
    _ = bazaar;
}

test "receipt config reads ids and dids and refuses anything else" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const config = try Config.parse(a, " bazaar , shop-2 ,", " did:plc:one , did:web:label.example ");
    try std.testing.expectEqual(@as(usize, 2), config.enabled.len);
    try std.testing.expectEqualStrings("shop-2", config.enabled[1]);
    try std.testing.expect(config.allowsArtist("did:web:label.example"));
    try std.testing.expect(!config.allowsArtist("did:plc:two"));
    try std.testing.expect(!(try Config.parse(a, null, null)).allowsArtist("did:plc:one"));
    try std.testing.expect(!(try Config.parse(a, null, "")).allowsArtist("did:plc:one"));
    try std.testing.expectError(error.InvalidReceiptConfig, Config.parse(a, "Bazaar", null));
    try std.testing.expectError(error.InvalidReceiptConfig, Config.parse(a, null, "not-a-did"));
}

const FakeReceipts = struct {
    held: bool = false,
    fail: bool = false,
    calls: usize = 0,

    fn port(self: *FakeReceipts) policy.Evidence {
        return .{ .context = self, .payments_fn = noPayments, .receipts_fn = holdsReceipt };
    }

    fn noPayments(_: *anyopaque, _: std.mem.Allocator, _: []const u8, _: []const u8, _: policy.Brokers) anyerror![]const policy.Payment {
        return &.{};
    }

    fn holdsReceipt(context: *anyopaque, _: std.mem.Allocator, reader: []const u8, authority: []const u8, receipt: policy.Receipt) anyerror!bool {
        const self: *FakeReceipts = @ptrCast(@alignCast(context));
        try std.testing.expectEqualStrings("did:plc:fan", reader);
        try std.testing.expectEqualStrings("did:plc:artist", authority);
        try std.testing.expectEqualStrings("com.example.receipt", receipt.format);
        self.calls += 1;
        if (self.fail) return error.StorefrontUnavailable;
        return self.held;
    }
};

const space_uri = "at://did:plc:artist/space/fm.plyr.dev.audio/3album";
const offer = "at://did:plc:artist/fm.plyr.dev.policy/3offer";
const receipt_rule: policy.Rule = .{ .receipt = .{ .format = "com.example.receipt", .issuer = "did:web:shop.example", .good = "at://did:plc:artist/com.example.product/3rx" } };

test "a receipt rule opens nothing without a storefront verifier" {
    var receipts: FakeReceipts = .{ .held = true };
    var evidence = receipts.port();
    evidence.receipts_fn = null;
    try std.testing.expect(!try policy.allows(std.testing.allocator, &.{.{ .uri = offer, .spaces = &.{space_uri}, .rule = receipt_rule }}, "did:plc:fan", "did:plc:artist", evidence));
}

test "a receipt rule passes when the provider's verifier finds a receipt" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const policies = [_]policy.Policy{.{ .uri = offer, .spaces = &.{space_uri}, .rule = receipt_rule }};
    var receipts: FakeReceipts = .{};
    try std.testing.expect(!try policy.allows(a, &policies, "did:plc:fan", "did:plc:artist", receipts.port()));
    receipts.held = true;
    try std.testing.expect(try policy.allows(a, &policies, "did:plc:fan", "did:plc:artist", receipts.port()));
    try std.testing.expectEqual(@as(usize, 2), receipts.calls);
}

test "an unreachable storefront is unavailable, not a denial, unless another policy allows" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    var receipts: FakeReceipts = .{ .fail = true };
    const bought = policy.Policy{ .uri = offer, .spaces = &.{space_uri}, .rule = receipt_rule };
    try std.testing.expectError(error.StorefrontUnavailable, policy.allows(a, &.{bought}, "did:plc:fan", "did:plc:artist", receipts.port()));
    try std.testing.expect(try policy.allows(a, &.{ bought, .{ .uri = offer, .spaces = &.{space_uri}, .rule = .signed_in } }, "did:plc:fan", "did:plc:artist", receipts.port()));
    try std.testing.expectEqual(@as(usize, 1), receipts.calls);
}
