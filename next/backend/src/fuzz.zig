//! Property harnesses for the code that reads untrusted input, run by
//! `zig build fuzz -Dhegel`. `-Dfuzz-only=<name>[,<name>...]` runs the groups
//! whose name contains one of them; `-Dfuzz-cases` or `HEGEL_TEST_CASES` sets the cases per
//! property.

const std = @import("std");

const groups = .{
    .{ "downloads", @import("fuzz/downloads.zig") },
    .{ "attested", @import("fuzz/attested.zig") },
    .{ "bazaar", @import("fuzz/bazaar.zig") },
    .{ "uploads", @import("fuzz/uploads.zig") },
    .{ "identity", @import("fuzz/identity.zig") },
    .{ "http", @import("fuzz/http.zig") },
    .{ "text", @import("fuzz/text.zig") },
    .{ "records", @import("fuzz/records.zig") },
    .{ "pagination", @import("fuzz/pagination.zig") },
    .{ "await", @import("fuzz/await.zig") },
    .{ "health", @import("fuzz/health.zig") },
    .{ "like_counts", @import("fuzz/like_counts.zig") },
    .{ "jams", @import("fuzz/jams.zig") },
    .{ "jams_wire", @import("fuzz/jams_wire.zig") },
    .{ "projector", @import("fuzz/projector.zig") },
};

pub fn main() !void {
    const filter: ?[]const u8 = if (std.c.getenv("FUZZ_ONLY")) |only| std.mem.span(only) else null;
    var failed = false;
    inline for (groups) |group| {
        if (selected(filter, group[0])) {
            std.debug.print("== {s}\n", .{group[0]});
            group[1].run() catch {
                failed = true;
            };
        }
    }
    if (failed) std.process.exit(1);
}

fn selected(filter: ?[]const u8, name: []const u8) bool {
    var parts = std.mem.splitScalar(u8, filter orelse return true, ',');
    while (parts.next()) |part| if (std.mem.indexOf(u8, name, part) != null) return true;
    return false;
}
