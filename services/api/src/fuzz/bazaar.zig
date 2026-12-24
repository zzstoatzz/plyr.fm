const std = @import("std");
const hegel = @import("hegel");
const gen = @import("gen.zig");
const bazaar = @import("../internal/space/bazaar.zig");

pub fn run() error{PropertyFailed}!void {
    try gen.runAll(.{.{ "bazaar.receipt_binding", receiptBinding }});
}

/// One field of a real receipt changed by one byte, or the buyer swapped: the
/// receipt verifies exactly when only an unsigned field changed.
fn receiptBinding(_: void, case: *hegel.TestCase) !void {
    var debug: gen.Debug = .init(std.heap.page_allocator, .{});
    defer gen.noLeaks(&debug);
    var arena = std.heap.ArenaAllocator.init(debug.allocator());
    defer arena.deinit();
    const a = arena.allocator();
    const fixture = try std.json.parseFromSliceLeaky(std.json.Value, a, bazaar.fixture_json, .{});
    const buyer = fixture.object.get("buyer").?.string;
    const document = fixture.object.get("document").?;
    var value = fixture.object.getPtr("receipt").?.object.get("value").?;
    const Field = struct { path: []const []const u8, signed: bool };
    const fields = [_]Field{
        .{ .path = &.{"purchasedAt"}, .signed = true },
        .{ .path = &.{ "payment", "ref" }, .signed = true },
        .{ .path = &.{ "purchasedGood", "uri" }, .signed = true },
        .{ .path = &.{ "listing", "cid" }, .signed = true },
        .{ .path = &.{ "licenseGrant", "cid" }, .signed = true },
        .{ .path = &.{"storefrontSig"}, .signed = true },
        .{ .path = &.{ "payment", "processor" }, .signed = false },
        .{ .path = &.{"merchantDid"}, .signed = false },
        .{ .path = &.{ "listing", "uri" }, .signed = false },
    };
    const swap_buyer = try case.int(u8, 0, 4) == 0;
    const reader = if (swap_buyer) "did:plc:t44345nyd7jmxfs5hxs4doch" else buyer;
    var changed_signed = swap_buyer;
    if (!swap_buyer) {
        const chosen = try gen.pick(case, Field, &fields);
        var target = &value.object;
        for (chosen.path[0 .. chosen.path.len - 1]) |key| target = &target.getPtr(key).?.object;
        const slot = target.getPtr(chosen.path[chosen.path.len - 1]).?;
        const text = try a.dupe(u8, slot.string);
        const at = try case.index(text.len);
        const replacement = try case.int(u8, 0x21, 0x7e);
        if (text[at] == replacement) return;
        text[at] = replacement;
        slot.* = .{ .string = text };
        changed_signed = chosen.signed;
    }
    const accepted = try bazaar.signed(a, document, "did:web:bazaar.whereditgo.diamonds", value, reader);
    if (accepted == changed_signed) return case.fail("bazaar receipt check disagreed with what its signature covers");
}
