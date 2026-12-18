//! Network adapters for the access core: DID signing keys through Zat's
//! resolver, a space authority's policy records from their PDS,
//! broker-verified attested.network payments from the reader's PDS, and the
//! public records and DID documents storefront receipt verifiers read
//! (providers.zig).

const std = @import("std");
const zat = @import("zat");
const managed_space = @import("managed_space.zig");
const access = @import("access.zig");
const policy = @import("policy.zig");
const attested = @import("attested.zig");
const providers = @import("providers.zig");
const safe_endpoint = @import("../net/safe_endpoint.zig");
const pinned_tls = @import("../net/pinned_tls.zig");
const logfire = @import("logfire");
const identity_cache = @import("identity_cache.zig");
pub const IdentityCache = identity_cache.IdentityCache;

pub const Caches = @import("caches.zig").Caches;

/// listRecords pages read per payment or policy collection
const max_pages = 5;
/// records asked for per listRecords page (the `limit` in every path below)
const page_limit = 100;

const user_agent = "plyr.fm-zig-api/0.1 (+https://plyr.fm)";

/// Which brokers' payment proofs count when a policy names none, read per
/// check from `SUPPORT_TRUSTED_BROKERS` (comma-separated DIDs; default
/// broker.atmosphere.money). A policy that names its own brokers uses those.
pub const SupportSources = struct {
    trusted_brokers: []const []const u8 = &attested.default_trusted_brokers,

    pub fn fromEnv(allocator: std.mem.Allocator) !SupportSources {
        return parse(allocator, getenv("SUPPORT_TRUSTED_BROKERS"));
    }

    pub fn parse(allocator: std.mem.Allocator, brokers: ?[]const u8) !SupportSources {
        var sources: SupportSources = .{};
        if (brokers) |list| {
            var dids: std.ArrayList([]const u8) = .empty;
            var parts = std.mem.splitScalar(u8, list, ',');
            while (parts.next()) |part| {
                const did = std.mem.trim(u8, part, " ");
                if (did.len == 0) continue;
                if (zat.Did.parse(did) == null) return error.InvalidSupportConfig;
                try dids.append(allocator, did);
            }
            if (dids.items.len == 0) return error.InvalidSupportConfig;
            sources.trusted_brokers = try dids.toOwnedSlice(allocator);
        }
        return sources;
    }
};

fn getenv(name: [*:0]const u8) ?[]const u8 {
    const value = std.c.getenv(name) orelse return null;
    return std.mem.span(value);
}

pub const Network = struct {
    io: std.Io,
    allocator: std.mem.Allocator,
    resolver: zat.DidResolver,
    transport: zat.HttpTransport,
    deadline_ns: ?i96 = null,
    /// shared across requests; null reads everything every time
    caches: ?*Caches = null,

    pub fn init(io: std.Io, allocator: std.mem.Allocator, plc_url: []const u8) Network {
        var resolver = zat.DidResolver.init(io, allocator);
        resolver.transport.user_agent = user_agent;
        resolver.plc_url = plc_url;
        return .{
            .io = io,
            .allocator = allocator,
            .resolver = resolver,
            .transport = zat.HttpTransport.initWithUserAgent(io, allocator, user_agent),
        };
    }

    pub fn deinit(self: *Network) void {
        self.transport.deinit();
        self.resolver.deinit();
    }

    fn clock(self: *Network) i64 {
        return std.Io.Timestamp.now(self.io, .real).toSeconds();
    }

    pub fn checkDeadline(self: *Network) !void {
        try self.io.checkCancel();
        if (self.deadline_ns) |deadline| {
            if (std.Io.Clock.awake.now(self.io).nanoseconds >= deadline) return error.AuthorizationUnavailable;
        }
    }

    fn requestBudget(self: *Network) !u64 {
        try self.checkDeadline();
        if (self.deadline_ns) |deadline| {
            const remaining = deadline - std.Io.Clock.awake.now(self.io).nanoseconds;
            if (remaining <= 0) return error.AuthorizationUnavailable;
            return @intCast(@min(remaining, 5 * std.time.ns_per_s));
        }
        return 5 * std.time.ns_per_s;
    }

    pub fn keys(self: *Network) managed_space.KeyLookup {
        return .{ .context = self, .lookup_fn = lookupKey };
    }

    pub fn evidence(self: *Network) policy.Evidence {
        return .{ .context = self, .payments_fn = loadPayments, .receipts_fn = holdsReceipt };
    }

    /// public records from any repo, for receipt verifiers
    pub fn records(self: *Network) providers.Records {
        return .{ .context = self, .list_fn = listRecords, .get_fn = getRecord, .document_fn = getDocument };
    }

    pub fn policies(self: *Network) access.PolicySource {
        return .{ .context = self, .list_fn = listPolicies };
    }

    fn lookupKey(context: *anyopaque, allocator: std.mem.Allocator, did_text: []const u8) anyerror![]const u8 {
        const self: *Network = @ptrCast(@alignCast(context));
        const found = try self.identity(did_text);
        return allocator.dupe(u8, found.key() orelse return error.InvalidSigningKey);
    }

    /// Drop a cached identity so the next lookup reads it fresh; true when
    /// one was cached (a retry can then tell a rotated key from a bad one).
    pub fn forget(self: *Network, did_text: []const u8) bool {
        const caches = self.caches orelse return false;
        return caches.identities.forget(did_text);
    }

    /// The PDS and `#atproto` key `did_text` declares, from the shared cache
    /// when it is fresh. A key that doesn't belong to the DID is left out.
    fn identity(self: *Network, did_text: []const u8) !identity_cache.Identity {
        try self.checkDeadline();
        const did = zat.Did.parse(did_text) orelse return error.InvalidIdentity;
        const now = self.clock();
        if (self.caches) |caches| if (caches.identities.get(did_text, now)) |hit| return hit;
        const span = logfire.span("space.did_resolve", .{ .did = did_text });
        defer span.end();
        var document = try self.resolver.resolve(did);
        defer document.deinit();
        if (!std.mem.eql(u8, document.id, did_text)) return error.InvalidIdentity;
        const key: ?[]const u8 = if (document.signingKey()) |method| blk: {
            const owned = std.mem.eql(u8, method.controller, did_text) and
                std.mem.startsWith(u8, method.id, did_text) and
                std.mem.eql(u8, method.id[did_text.len..], "#atproto");
            break :blk if (owned) method.public_key_multibase else null;
        } else null;
        const pds = document.pdsEndpoint();
        // an endpoint or key too long to keep is not one anyone uses
        const found = identity_cache.Identity.init(now + identity_cache.ttl_seconds, pds, key) orelse
            return error.InvalidIdentity;
        if (self.caches) |caches| caches.identities.put(did_text, found);
        return found;
    }

    /// Broker-verified payments from `payer` to `recipient`, by the given
    /// brokers or else the deployment's trusted set.
    fn loadPayments(context: *anyopaque, allocator: std.mem.Allocator, payer: []const u8, recipient: []const u8, brokers: policy.Brokers) anyerror![]const policy.Payment {
        const self: *Network = @ptrCast(@alignCast(context));
        // DIDs are restricted to [A-Za-z0-9._:%-], all query-safe.
        if (zat.Did.parse(payer) == null or zat.Did.parse(recipient) == null) return error.InvalidIdentity;
        const trusted = brokers orelse (try SupportSources.fromEnv(allocator)).trusted_brokers;
        try self.checkDeadline();
        var verified: std.ArrayList(policy.Payment) = .empty;
        var seen: std.StringHashMapUnmanaged(void) = .empty;
        const pds = try self.pdsOf(allocator, payer);
        for (attested.payment_collections) |collection| {
            var page_cursor: ?[]const u8 = null;
            var page: usize = 0;
            while (page < max_pages) : (page += 1) {
                const path = if (page_cursor) |c|
                    try std.fmt.allocPrint(allocator, "/xrpc/com.atproto.repo.listRecords?repo={s}&collection={s}&limit=100&cursor={f}", .{ payer, collection, std.fmt.alt(std.Uri.Component{ .raw = c }, .formatQuery) })
                else
                    try std.fmt.allocPrint(allocator, "/xrpc/com.atproto.repo.listRecords?repo={s}&collection={s}&limit=100", .{ payer, collection });
                const body = (try self.repoJson(allocator, payer, pds, path)) orelse break;
                const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
                try validatePage(parsed);
                for (try attested.proofRefs(allocator, parsed, payer, recipient, trusted)) |proof| {
                    if (seen.contains(proof.payment_uri)) continue;
                    if (!try self.proofVerified(allocator, proof)) continue;
                    try seen.put(allocator, proof.payment_uri, {});
                    try verified.append(allocator, try attested.paymentOf(allocator, proof.payment));
                }
                page_cursor = nextCursor(parsed) orelse break;
            }
            if (page == max_pages and page_cursor != null) return error.SupporterCheckIncomplete;
        }
        return verified.toOwnedSlice(allocator);
    }

    /// A receipt from the storefront the artist named, checked by the
    /// provider's verifier when `RECEIPT_PROVIDERS` and `RECEIPT_ARTISTS` let it.
    fn holdsReceipt(context: *anyopaque, allocator: std.mem.Allocator, reader: []const u8, authority: []const u8, receipt: policy.Receipt) anyerror!bool {
        const self: *Network = @ptrCast(@alignCast(context));
        if (zat.Did.parse(reader) == null or zat.Did.parse(authority) == null) return error.InvalidIdentity;
        const config = try providers.Config.fromEnv(allocator);
        const key = try std.fmt.allocPrint(allocator, "{s}|{s}|{s}|{s}|{s}", .{ reader, authority, receipt.format, receipt.issuer, receipt.good });
        const now = self.clock();
        if (self.caches) |caches| if (try caches.receipts.get(allocator, key, now) != null) return true;
        const held = try providers.holds(allocator, &providers.builtin, config, self.records(), reader, authority, receipt);
        // only a yes is kept: a purchase made a moment ago must count on the next check.
        // a no also drops the storefront's kept document, in case its key changed since
        if (self.caches) |caches| {
            if (held) caches.receipts.put(key, "held", now + Caches.receipt_ttl, now) else caches.documents.forget(receipt.issuer);
        }
        return held;
    }

    fn listRecords(context: *anyopaque, allocator: std.mem.Allocator, repo: []const u8, collection: []const u8) anyerror![]const std.json.Value {
        const self: *Network = @ptrCast(@alignCast(context));
        if (zat.Did.parse(repo) == null) return error.InvalidIdentity;
        if (zat.Nsid.parse(collection) == null) return error.InvalidCollection;
        const pds = try self.pdsOf(allocator, repo);
        var out: std.ArrayList(std.json.Value) = .empty;
        var page_cursor: ?[]const u8 = null;
        var page: usize = 0;
        while (page < max_pages) : (page += 1) {
            const path = if (page_cursor) |c|
                try std.fmt.allocPrint(allocator, "/xrpc/com.atproto.repo.listRecords?repo={s}&collection={s}&limit=100&cursor={f}", .{ repo, collection, std.fmt.alt(std.Uri.Component{ .raw = c }, .formatQuery) })
            else
                try std.fmt.allocPrint(allocator, "/xrpc/com.atproto.repo.listRecords?repo={s}&collection={s}&limit=100", .{ repo, collection });
            const body = (try self.repoJson(allocator, repo, pds, path)) orelse break;
            const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
            try validatePage(parsed);
            try out.appendSlice(allocator, parsed.object.get("records").?.array.items);
            page_cursor = nextCursor(parsed) orelse break;
        }
        if (page == max_pages and page_cursor != null) return error.RecordListIncomplete;
        return out.toOwnedSlice(allocator);
    }

    fn getRecord(context: *anyopaque, allocator: std.mem.Allocator, uri: []const u8) anyerror!?std.json.Value {
        const self: *Network = @ptrCast(@alignCast(context));
        const at = zat.AtUri.parse(uri) orelse return error.InvalidRecordUri;
        const repo = at.authority();
        if (zat.Did.parse(repo) == null) return error.InvalidIdentity;
        const collection = at.collection() orelse return error.InvalidRecordUri;
        if (zat.Nsid.parse(collection) == null) return error.InvalidRecordUri;
        const rkey = at.rkey() orelse return error.InvalidRecordUri;
        if (zat.Rkey.parse(rkey) == null) return error.InvalidRecordUri;
        const pds = try self.pdsOf(allocator, repo);
        const path = try std.fmt.allocPrint(allocator, "/xrpc/com.atproto.repo.getRecord?repo={s}&collection={s}&rkey={s}", .{ repo, collection, rkey });
        const body = (try self.repoJson(allocator, repo, pds, path)) orelse return null;
        const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
        if (parsed != .object or parsed.object.get("value") == null) return error.InvalidRecordResponse;
        return parsed;
    }

    /// A DID document as published, unparsed, so a verifier sees fields such
    /// as a storefront key's `revoked`. did:web from its did.json (host only,
    /// no port or path), did:plc from the PLC directory.
    fn getDocument(context: *anyopaque, allocator: std.mem.Allocator, did_text: []const u8) anyerror!?std.json.Value {
        const self: *Network = @ptrCast(@alignCast(context));
        if (zat.Did.parse(did_text) == null) return error.InvalidIdentity;
        const now = self.clock();
        if (self.caches) |caches| if (try caches.documents.get(allocator, did_text, now)) |kept| {
            return try std.json.parseFromSliceLeaky(std.json.Value, allocator, kept, .{});
        };
        const web = "did:web:";
        const plc = "did:plc:";
        const body = if (std.mem.startsWith(u8, did_text, web)) blk: {
            const host = did_text[web.len..];
            if (host.len == 0 or std.mem.indexOfAny(u8, host, ":%/") != null) return error.InvalidIdentity;
            const base = try std.fmt.allocPrint(allocator, "https://{s}", .{host});
            break :blk try self.getJson(allocator, base, "/.well-known/did.json");
        } else if (std.mem.startsWith(u8, did_text, plc))
            try self.getJson(allocator, self.resolver.plc_url, try std.fmt.allocPrint(allocator, "/{s}", .{did_text}))
        else
            return error.InvalidIdentity;
        const text = body orelse return null;
        const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, text, .{});
        if (parsed != .object) return error.InvalidDidDocument;
        if (self.caches) |caches| if (text.len <= Caches.max_document_bytes) caches.documents.put(did_text, text, now + Caches.document_ttl, now);
        return parsed;
    }

    /// The policies `authority` publishes for spaces of `space_type`. A
    /// malformed record opens nothing; an unreadable repo is an error.
    fn listPolicies(context: *anyopaque, allocator: std.mem.Allocator, authority: []const u8, collection: []const u8, space_type: []const u8) anyerror![]const policy.Policy {
        const self: *Network = @ptrCast(@alignCast(context));
        if (zat.Did.parse(authority) == null) return error.InvalidIdentity;
        if (zat.Nsid.parse(collection) == null) return error.InvalidPolicyCollection;
        const pds = try self.pdsOf(allocator, authority);
        var out: std.ArrayList(policy.Policy) = .empty;
        var page_cursor: ?[]const u8 = null;
        var page: usize = 0;
        while (page < max_pages) : (page += 1) {
            const path = if (page_cursor) |c|
                try std.fmt.allocPrint(allocator, "/xrpc/com.atproto.repo.listRecords?repo={s}&collection={s}&limit=100&cursor={f}", .{ authority, collection, std.fmt.alt(std.Uri.Component{ .raw = c }, .formatQuery) })
            else
                try std.fmt.allocPrint(allocator, "/xrpc/com.atproto.repo.listRecords?repo={s}&collection={s}&limit=100", .{ authority, collection });
            const body = (try self.repoJson(allocator, authority, pds, path)) orelse break;
            const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
            try validatePage(parsed);
            for (parsed.object.get("records").?.array.items) |item| {
                if (try policy.parse(allocator, item, collection, space_type)) |entry| try out.append(allocator, entry);
            }
            page_cursor = nextCursor(parsed) orelse break;
        }
        if (page == max_pages and page_cursor != null) return error.PolicyListIncomplete;
        return out.toOwnedSlice(allocator);
    }

    fn proofVerified(self: *Network, allocator: std.mem.Allocator, proof: attested.ProofRef) !bool {
        if (zat.Rkey.parse(proof.rkey) == null) return false;
        const pds = try self.pdsOf(allocator, proof.broker);
        const path = try std.fmt.allocPrint(allocator, "/xrpc/com.atproto.repo.getRecord?repo={s}&collection={s}&rkey={s}", .{ proof.broker, attested.proof_collection, proof.rkey });
        const body = (try self.repoJson(allocator, proof.broker, pds, path)) orelse return false;
        const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
        return attested.proofVerifies(allocator, parsed, proof);
    }

    fn pdsOf(self: *Network, allocator: std.mem.Allocator, did_text: []const u8) ![]const u8 {
        const found = try self.identity(did_text);
        return allocator.dupe(u8, found.pds() orelse return error.EndpointMissing);
    }

    /// `getJson` from `did`'s PDS. A PDS that fails may be one the account
    /// left, so its cached identity is dropped and the next check resolves it.
    fn repoJson(self: *Network, allocator: std.mem.Allocator, did: []const u8, pds: []const u8, path: []const u8) !?[]const u8 {
        return self.getJson(allocator, pds, path) catch |err| {
            _ = self.forget(did);
            return err;
        };
    }

    /// GET from a DID-declared PDS, address-pinned past SSRF checks. Null on
    /// 404; any other non-200 answer is an error, never an empty result.
    fn getJson(self: *Network, allocator: std.mem.Allocator, pds: []const u8, path: []const u8) !?[]const u8 {
        try self.checkDeadline();
        const span = logfire.span("space.fetch", .{ .@"server.address" = pds, .@"url.path" = path[0 .. std.mem.indexOfScalar(u8, path, '?') orelse path.len] });
        defer span.end();
        var endpoint = try safe_endpoint.resolve(self.io, allocator, pds);
        defer endpoint.deinit(allocator);
        const url = try std.fmt.allocPrint(allocator, "{s}{s}", .{ endpoint.base_url, path });
        try pinned_tls.prepare(self.io, &self.transport);
        var result = try self.transport.fetch(.{
            .url = url,
            .accept = "application/json",
            .max_response_size = 1024 * 1024,
            .on_redirect = .refuse,
            .resolved_connection = endpoint.connection(),
            .deadline_ns = try self.requestBudget(),
        });
        defer result.deinit(self.transport.allocator);
        if (result.status != .ok) {
            if (result.status != .not_found) return error.UpstreamRejected;
            return null;
        }
        return try allocator.dupe(u8, result.body);
    }
};

test "an expired budget rejects before any identity lookup" {
    var network = Network.init(std.testing.io, std.testing.allocator, "http://127.0.0.1:1");
    defer network.deinit();
    network.deadline_ns = std.Io.Clock.awake.now(std.testing.io).nanoseconds - 1;
    try std.testing.expectError(error.AuthorizationUnavailable, network.evidence().payments(std.testing.allocator, "did:plc:viewer", "did:plc:artist", null));
    try std.testing.expectError(error.AuthorizationUnavailable, network.requestBudget());
}

test "a cached identity answers without plc.directory until it is forgotten" {
    var caches = Caches.init(std.testing.allocator, std.testing.io);
    defer caches.deinit();
    const cache = &caches.identities;
    var network = Network.init(std.testing.io, std.testing.allocator, "http://127.0.0.1:1");
    defer network.deinit();
    network.caches = &caches;
    const now = std.Io.Timestamp.now(std.testing.io, .real).toSeconds();
    cache.put("did:plc:artist", identity_cache.Identity.init(now + 60, "https://pds.example", "zArtistKey").?);

    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    try std.testing.expectEqualStrings("zArtistKey", try network.keys().lookup(a, "did:plc:artist"));
    try std.testing.expectEqualStrings("https://pds.example", try network.pdsOf(a, "did:plc:artist"));

    try std.testing.expect(network.forget("did:plc:artist"));
    try std.testing.expect(!network.forget("did:plc:artist"));
    try std.testing.expect(std.meta.isError(network.keys().lookup(a, "did:plc:artist")));

    // a PDS that fails a read drops the identity, so the next check resolves it again
    cache.put("did:plc:artist", identity_cache.Identity.init(now + 60, "https://127.0.0.1:1", "zArtistKey").?);
    try std.testing.expect(std.meta.isError(network.policies().list(a, "did:plc:artist", "fm.plyr.policy", "fm.plyr.audio")));
    try std.testing.expect(!network.forget("did:plc:artist"));
}

test "a verified receipt answers again without reading the buyer's repo" {
    var caches = Caches.init(std.testing.allocator, std.testing.io);
    defer caches.deinit();
    var network = Network.init(std.testing.io, std.testing.allocator, "http://127.0.0.1:1");
    defer network.deinit();
    network.caches = &caches;
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const receipt: policy.Receipt = .{ .format = "diamonds.whereditgo.bazaar.purchase.receipt", .issuer = "did:web:shop.example", .good = "at://did:plc:artist/fm.plyr.list/album" };
    const now = network.clock();
    caches.receipts.put("did:plc:fan|did:plc:artist|diamonds.whereditgo.bazaar.purchase.receipt|did:web:shop.example|at://did:plc:artist/fm.plyr.list/album", "held", now + 60, now);
    try std.testing.expect(try network.evidence().holds(a, "did:plc:fan", "did:plc:artist", receipt));
    // someone else's purchase is not this listener's
    try std.testing.expect(!(network.evidence().holds(a, "did:plc:other", "did:plc:artist", receipt) catch false));
}

/// The cursor to read on from, or null once a page came back short: PDSes
/// return a cursor with every non-empty page, so following it past a short
/// one costs a round trip that only ever finds nothing.
fn nextCursor(page: std.json.Value) ?[]const u8 {
    if (page.object.get("records").?.array.items.len < page_limit) return null;
    return attested.cursor(page);
}

test "a short page ends the listing even when it carries a cursor" {
    var short = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, "{\"records\":[{}],\"cursor\":\"next\"}", .{});
    defer short.deinit();
    try std.testing.expect(nextCursor(short.value) == null);

    var full: std.ArrayList(u8) = .empty;
    defer full.deinit(std.testing.allocator);
    try full.appendSlice(std.testing.allocator, "{\"records\":[");
    for (0..page_limit) |i| try full.appendSlice(std.testing.allocator, if (i == 0) "{}" else ",{}");
    try full.appendSlice(std.testing.allocator, "],\"cursor\":\"next\"}");
    var page = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, full.items, .{});
    defer page.deinit();
    try std.testing.expectEqualStrings("next", nextCursor(page.value).?);
}

fn validatePage(page: std.json.Value) !void {
    const records = if (page == .object) page.object.get("records") else null;
    if (records == null or records.? != .array) return error.InvalidSupporterResponse;
    if (page.object.get("cursor")) |cursor| {
        if (cursor != .string) return error.InvalidSupporterResponse;
    }
}

test "budgeted supporter pages distinguish absent from malformed cursors" {
    for ([_][]const u8{ "{\"records\":[]}", "{\"records\":[],\"cursor\":\"next\"}" }) |body| {
        var parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, body, .{});
        defer parsed.deinit();
        try validatePage(parsed.value);
    }
    for ([_][]const u8{ "{\"records\":[],\"cursor\":null}", "{\"records\":[],\"cursor\":3}", "{\"records\":[],\"cursor\":false}", "{\"records\":{}}" }) |body| {
        var parsed = try std.json.parseFromSlice(std.json.Value, std.testing.allocator, body, .{});
        defer parsed.deinit();
        try std.testing.expectError(error.InvalidSupporterResponse, validatePage(parsed.value));
    }
}

test "support sources default to atmosphere money" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const defaults = try SupportSources.parse(a, null);
    try std.testing.expectEqual(@as(usize, 1), defaults.trusted_brokers.len);
    try std.testing.expectEqualStrings(attested.default_trusted_brokers[0], defaults.trusted_brokers[0]);

    const configured = try SupportSources.parse(a, " did:plc:one , did:web:broker.example ,");
    try std.testing.expectEqual(@as(usize, 2), configured.trusted_brokers.len);
    try std.testing.expectEqualStrings("did:plc:one", configured.trusted_brokers[0]);
    try std.testing.expectEqualStrings("did:web:broker.example", configured.trusted_brokers[1]);

    try std.testing.expectError(error.InvalidSupportConfig, SupportSources.parse(a, "not-a-did"));
    try std.testing.expectError(error.InvalidSupportConfig, SupportSources.parse(a, ""));
}

test {
    _ = providers;
    _ = identity_cache;
    _ = @import("caches.zig");
}
