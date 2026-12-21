//! Accounts minted only for next's live checks (live-check.pds.plyr.fm and
//! live-guest.pds.plyr.fm). What they upload plays from its own link and the
//! account's own page, so the checks can run against the real site, but it
//! never reaches feeds, search, charts, radio, suggestions or stats.

const dids = [_][]const u8{
    "did:plc:mztj7zist7lpmn535vyd535u",
    "did:plc:okjj4uukiw5mzizt34xlso7p",
};

const quoted = blk: {
    var list: []const u8 = "";
    for (dids, 0..) |did, i| list = list ++ (if (i == 0) "" else ", ") ++ "'" ++ did ++ "'";
    break :blk list;
};

/// A filter leaving out rows whose owner `column` is a check account.
pub fn excluded(comptime column: []const u8) []const u8 {
    return "  AND " ++ column ++ " NOT IN (" ++ quoted ++ ")";
}

test "the filter names every check account" {
    const std = @import("std");
    const filter = comptime excluded("v.owner_did");
    try std.testing.expectEqualStrings(
        "  AND v.owner_did NOT IN ('did:plc:mztj7zist7lpmn535vyd535u', 'did:plc:okjj4uukiw5mzizt34xlso7p')",
        filter,
    );
}
