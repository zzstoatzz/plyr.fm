//! Appearance and playback settings an account keeps across devices.

const std = @import("std");
const pg = @import("pg");
const tag_filter = @import("../domain/tag_filter.zig");
const artist = @import("../domain/artist.zig");
const zat = @import("zat");
const space_policy = @import("../space/policy.zig");
const postgres_test_lock = @import("../testing/postgres_lock.zig");

pub const Patch = struct {
    theme: ?[]const u8 = null,
    accent: ?[]const u8 = null,
    font: ?[]const u8 = null,
    keepPlaying: ?bool = null,
    playThrough: ?bool = null,
    tealScrobbling: ?bool = null,
    scale: ?u16 = null,
    hiddenTags: ?[]const []const u8 = null,
    /// the app profile links open in
    atprotoClient: ?[]const u8 = null,
    /// the doodl icon pack the app wears, as an at:// uri. "" goes back to plyr.fm's icons.
    iconPack: ?[]const u8 = null,
    /// "accent" recolors a pack's drawings to the accent color; "drawn" leaves them alone
    iconColors: ?[]const u8 = null,
    /// artist setting: let listeners leave timed comments on your tracks
    allowComments: ?bool = null,
    /// page setting: show your likes to visitors of your page (off by default)
    showLikes: ?bool = null,
    /// artist setting: where listeners can support you. "" clears it.
    supportUrl: ?[]const u8 = null,
    /// artist setting: where each release is sold. replaces the whole list.
    buyLinks: ?[]const artist.Offer = null,
    /// artist setting: links shown on your page. replaces the whole list.
    profileLinks: ?[]const artist.ProfileLink = null,
    /// artist setting: what sits behind your page. kind "photo" is the default.
    backdrop: ?artist.Backdrop = null,
    /// artist setting: stores they sell through, so their products can be
    /// picked under who can listen. replaces the whole list.
    stores: ?[]const Store = null,

    pub fn valid(self: Patch) bool {
        if (self.theme) |value| if (!oneOf(value, &.{ "system", "light", "dark" })) return false;
        if (self.font) |value| if (!oneOf(value, &.{ "comic-sans", "system", "mono", "serif" })) return false;
        if (self.atprotoClient) |value| if (!oneOf(value, &.{ "bsky", "blacksky", "witchsky", "reddwarf", "parfait", "pdsls" })) return false;
        if (self.iconPack) |value| if (value.len != 0 and !validIconPack(value)) return false;
        if (self.iconColors) |value| if (!oneOf(value, &.{ "accent", "drawn" })) return false;
        if (self.scale) |value| if (value != 90 and value != 100 and value != 115 and value != 130) return false;
        if (self.accent) |value| if (!artist.validColor(value)) return false;
        if (self.hiddenTags) |values| {
            for (values) |value| if (!tag_filter.valid(value)) return false;
        }
        if (self.supportUrl) |value| if (value.len != 0 and !artist.validLink(value)) return false;
        if (self.buyLinks) |offers| {
            if (offers.len > artist.max_offers) return false;
            for (offers, 0..) |offer, index| {
                if (!artist.validOffer(offer)) return false;
                for (offers[0..index]) |earlier| if (std.mem.eql(u8, earlier.subject, offer.subject)) return false;
            }
        }
        if (self.profileLinks) |links| {
            if (links.len > artist.max_profile_links) return false;
            for (links) |link| if (!artist.validProfileLink(link)) return false;
        }
        if (self.backdrop) |backdrop| if (!artist.validBackdrop(backdrop)) return false;
        if (self.stores) |stores| {
            if (stores.len > max_stores) return false;
            for (stores, 0..) |store, index| {
                if (!space_policy.validProvider(store.provider) or zat.Did.parse(store.shop) == null) return false;
                if (store.storefront) |storefront| if (zat.Did.parse(storefront) == null) return false;
                for (stores[0..index]) |earlier| if (std.mem.eql(u8, earlier.provider, store.provider) and std.mem.eql(u8, earlier.shop, store.shop)) return false;
            }
        }
        return true;
    }

    pub fn empty(self: Patch) bool {
        return self.theme == null and self.accent == null and self.font == null and self.keepPlaying == null and self.playThrough == null and self.tealScrobbling == null and self.scale == null and self.hiddenTags == null and self.atprotoClient == null and self.iconPack == null and self.iconColors == null and self.allowComments == null and self.showLikes == null and self.supportUrl == null and self.buyLinks == null and self.profileLinks == null and self.backdrop == null and self.stores == null;
    }
};

/// A store an artist sells through: the provider and the account whose repo
/// holds the shop's catalog (often the artist, sometimes a label's shop).
pub const Store = struct {
    provider: []const u8,
    shop: []const u8,
    /// the storefront DID that signs the shop's receipts, for stores where
    /// that isn't the shop account (bazaar: each seller's own did:web)
    storefront: ?[]const u8 = null,
};

pub const max_stores = 8;

const icon_pack_collection = "tech.waow.doodl.iconpack";

fn validIconPack(value: []const u8) bool {
    if (value.len > 512) return false;
    const uri = zat.AtUri.parse(value) orelse return false;
    if (zat.Did.parse(uri.authority()) == null) return false;
    return std.mem.eql(u8, uri.collection() orelse return false, icon_pack_collection) and uri.rkey() != null;
}

fn oneOf(value: []const u8, allowed: []const []const u8) bool {
    for (allowed) |candidate| if (std.mem.eql(u8, value, candidate)) return true;
    return false;
}

pub const Preferences = struct {
    pool: *pg.Pool,

    /// The account's settings as a JSON object, owned by `allocator`.
    pub fn read(self: Preferences, allocator: std.mem.Allocator, owner: []const u8) ![]const u8 {
        var row = try self.pool.row(read_sql, .{owner}) orelse return allocator.dupe(u8, "{}");
        defer row.deinit() catch {};
        return allocator.dupe(u8, try row.get([]const u8, 0));
    }

    /// The account's teal.fm switch, or null if it was never touched.
    pub fn scrobbles(self: Preferences, owner: []const u8) !?bool {
        var row = try self.pool.row(scrobbles_sql, .{owner}) orelse return null;
        defer row.deinit() catch {};
        return try row.get(?bool, 0);
    }

    /// Merges the patch into the account's settings and returns the result.
    pub fn merge(self: Preferences, allocator: std.mem.Allocator, owner: []const u8, patch: Patch) ![]const u8 {
        if (!patch.valid()) return error.InvalidPreferences;
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        var normalized = patch;
        if (patch.hiddenTags) |values| normalized.hiddenTags = tag_filter.canonical(arena.allocator(), values) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            else => return error.InvalidPreferences,
        };
        const json = try std.json.Stringify.valueAlloc(allocator, normalized, .{ .emit_null_optional_fields = false });
        defer allocator.free(json);
        var row = try self.pool.row(merge_sql, .{ owner, json }) orelse return error.PreferencesUnavailable;
        defer row.deinit() catch {};
        return allocator.dupe(u8, try row.get([]const u8, 0));
    }
};

const read_sql =
    \\SELECT value::text FROM plyr_account.preferences WHERE owner_did = $1
;

const scrobbles_sql =
    \\SELECT (value->>'tealScrobbling')::boolean FROM plyr_account.preferences WHERE owner_did = $1
;

const merge_sql =
    \\INSERT INTO plyr_account.preferences (owner_did, value)
    \\VALUES ($1, $2::jsonb)
    \\ON CONFLICT (owner_did) DO UPDATE SET
    \\  value = plyr_account.preferences.value || EXCLUDED.value,
    \\  updated_at = clock_timestamp()
    \\RETURNING value::text
;

test "a settings patch accepts only known values" {
    try std.testing.expect((Patch{ .theme = "dark", .accent = "#6a9fff", .font = "mono", .scale = 115, .keepPlaying = true }).valid());
    try std.testing.expect(!(Patch{ .theme = "neon" }).valid());
    try std.testing.expect(!(Patch{ .accent = "#12345" }).valid());
    try std.testing.expect(!(Patch{ .accent = "#12345g" }).valid());
    try std.testing.expect(!(Patch{ .font = "papyrus" }).valid());
    try std.testing.expect(!(Patch{ .scale = 200 }).valid());
    try std.testing.expect((Patch{ .atprotoClient = "blacksky" }).valid());
    try std.testing.expect(!(Patch{ .atprotoClient = "myspace" }).valid());
    try std.testing.expect(!(Patch{ .atprotoClient = "bsky" }).empty());
    try std.testing.expect((Patch{ .iconPack = "at://did:plc:vs3hnzq2daqbszxlysywzy54/tech.waow.doodl.iconpack/3n5cxabcdef22" }).valid());
    try std.testing.expect((Patch{ .iconPack = "" }).valid());
    try std.testing.expect(!(Patch{ .iconPack = "" }).empty());
    try std.testing.expect(!(Patch{ .iconPack = "at://plyr.fm/tech.waow.doodl.iconpack/3n5cxabcdef22" }).valid());
    try std.testing.expect(!(Patch{ .iconPack = "at://did:plc:vs3hnzq2daqbszxlysywzy54/tech.waow.doodl.drawing/3n5cxabcdef22" }).valid());
    try std.testing.expect(!(Patch{ .iconPack = "https://doodl.waow.tech" }).valid());
    try std.testing.expect((Patch{ .iconColors = "drawn" }).valid());
    try std.testing.expect(!(Patch{ .iconColors = "rainbow" }).valid());
    try std.testing.expect(!(Patch{ .iconColors = "accent" }).empty());
    try std.testing.expect(!(Patch{ .hiddenTags = &.{" -- "} }).valid());
    try std.testing.expect(!(Patch{ .hiddenTags = &.{} }).empty());
    try std.testing.expect((Patch{}).empty());
    try std.testing.expect(!(Patch{ .playThrough = false }).empty());
    try std.testing.expect(!(Patch{ .tealScrobbling = false }).empty());
    try std.testing.expect(!(Patch{ .showLikes = false }).empty());
    try std.testing.expect((Patch{ .supportUrl = "https://ko-fi.com/dawn" }).valid());
    try std.testing.expect((Patch{ .supportUrl = "" }).valid());
    try std.testing.expect(!(Patch{ .supportUrl = "javascript:alert(1)" }).valid());
    const album: artist.Offer = .{ .subject = "at://did:plc:a/fm.plyr.list/3x", .url = "https://dawn.bandcamp.com/album/tide", .amount = 800, .currency = "USD" };
    try std.testing.expect((Patch{ .buyLinks = &.{album} }).valid());
    try std.testing.expect(!(Patch{ .buyLinks = &.{ album, album } }).valid());
    try std.testing.expect(!(Patch{ .buyLinks = &.{.{ .subject = album.subject, .url = album.url, .amount = 800 }} }).valid());
    try std.testing.expect(!(Patch{ .buyLinks = &.{} }).empty());
    try std.testing.expect((Patch{ .profileLinks = &.{.{ .url = "https://dawn.bandcamp.com", .label = "bandcamp" }} }).valid());
    try std.testing.expect(!(Patch{ .profileLinks = &.{.{ .url = "http://dawn.example" }} }).valid());
    const one: artist.ProfileLink = .{ .url = "https://dawn.example" };
    const seven = [_]artist.ProfileLink{ one, one, one, one, one, one, one };
    try std.testing.expect(!(Patch{ .profileLinks = &seven }).valid());
    try std.testing.expect(!(Patch{ .profileLinks = &.{} }).empty());
    try std.testing.expect((Patch{ .backdrop = .{ .kind = "color", .color = "#1f7a55" } }).valid());
    try std.testing.expect(!(Patch{ .backdrop = .{ .kind = "image", .image = "https://elsewhere.example/a.png" } }).valid());
    try std.testing.expect(!(Patch{ .backdrop = .{ .kind = "photo" } }).empty());
    const shop: Store = .{ .provider = "bazaar", .shop = "did:plc:t44345nyd7jmxfs5hxs4doch" };
    try std.testing.expect((Patch{ .stores = &.{shop} }).valid());
    try std.testing.expect(!(Patch{ .stores = &.{ shop, shop } }).valid());
    try std.testing.expect(!(Patch{ .stores = &.{.{ .provider = "Bazaar", .shop = shop.shop }} }).valid());
    try std.testing.expect(!(Patch{ .stores = &.{.{ .provider = "bazaar", .shop = "whereditgo.diamonds" }} }).valid());
    try std.testing.expect((Patch{ .stores = &.{.{ .provider = "bazaar", .shop = shop.shop, .storefront = "did:web:shop.example" }} }).valid());
    try std.testing.expect(!(Patch{ .stores = &.{.{ .provider = "bazaar", .shop = shop.shop, .storefront = "shop.example" }} }).valid());
    try std.testing.expect(!(Patch{ .stores = &.{} }).empty());
}

test "account settings merge per owner" {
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
    _ = try pool.exec(@embedFile("migration_0036_account_preferences"), .{});

    const preferences: Preferences = .{ .pool = pool };
    const owner = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
    const none = try preferences.read(allocator, owner);
    defer allocator.free(none);
    try std.testing.expectEqualStrings("{}", none);
    try std.testing.expectEqual(null, try preferences.scrobbles(owner));
    const first = try preferences.merge(allocator, owner, .{ .theme = "dark", .scale = 115, .hiddenTags = &.{ " SUNO ", "ai", "ai" } });
    defer allocator.free(first);
    try std.testing.expectEqual(null, try preferences.scrobbles(owner));
    const second = try preferences.merge(allocator, owner, .{ .theme = "light", .keepPlaying = true, .tealScrobbling = true, .showLikes = true });
    defer allocator.free(second);
    try std.testing.expectEqual(true, try preferences.scrobbles(owner));
    const parsed = try std.json.parseFromSlice(Patch, allocator, second, .{});
    defer parsed.deinit();
    try std.testing.expectEqualStrings("light", parsed.value.theme.?);
    try std.testing.expectEqual(@as(usize, 2), parsed.value.hiddenTags.?.len);
    try std.testing.expectEqualStrings("ai", parsed.value.hiddenTags.?[0]);
    const cleared = try preferences.merge(allocator, owner, .{ .hiddenTags = &.{}, .tealScrobbling = false });
    defer allocator.free(cleared);
    try std.testing.expectEqual(false, try preferences.scrobbles(owner));
    const cleared_value = try std.json.parseFromSlice(Patch, allocator, cleared, .{});
    defer cleared_value.deinit();
    try std.testing.expectEqual(@as(usize, 0), cleared_value.value.hiddenTags.?.len);
    try std.testing.expectEqual(@as(?u16, 115), parsed.value.scale);
    try std.testing.expectEqual(@as(?bool, true), parsed.value.keepPlaying);
    try std.testing.expectEqual(@as(?bool, true), parsed.value.showLikes);
    try std.testing.expectEqual(@as(?bool, false), cleared_value.value.tealScrobbling);
    try std.testing.expectError(error.InvalidPreferences, preferences.merge(allocator, owner, .{ .font = "papyrus" }));
    const other = try preferences.read(allocator, "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb");
    defer allocator.free(other);
    try std.testing.expectEqualStrings("{}", other);
}
