//! AT Protocol Lexicon string constraints.
//!
//! `maxLength` counts UTF-8 bytes while `maxGraphemes` counts extended
//! grapheme clusters. Keeping this here prevents record decoders from quietly
//! substituting code points for user-perceived characters.

const std = @import("std");
const graphemes = @import("grapheme.zig");

pub const Error = error{
    InvalidUtf8,
    TooManyBytes,
    TooManyGraphemes,
};

pub fn validate(value: []const u8, max_bytes: usize, max_graphemes: usize) Error!void {
    if (value.len > max_bytes) return error.TooManyBytes;
    if (!std.unicode.utf8ValidateSlice(value)) return error.InvalidUtf8;

    var iterator = graphemes.iterator(value);
    var count: usize = 0;
    while (iterator.next() != null) {
        count += 1;
        if (count > max_graphemes) return error.TooManyGraphemes;
    }
}

/// The longest prefix of `value` that fits both limits, cut on a grapheme
/// boundary. For records written before a limit was enforced (plyr's old app let
/// bios and album names run long): read them, shortened, rather than drop them.
pub fn truncate(value: []const u8, max_bytes: usize, max_graphemes: usize) error{InvalidUtf8}![]const u8 {
    if (!std.unicode.utf8ValidateSlice(value)) return error.InvalidUtf8;
    var iterator = graphemes.iterator(value);
    var end: usize = 0;
    var count: usize = 0;
    while (iterator.next()) |cluster| {
        if (count == max_graphemes or cluster.offset + cluster.len > max_bytes) break;
        count += 1;
        end = cluster.offset + cluster.len;
    }
    return value[0..end];
}

test "truncate keeps whole graphemes within both limits" {
    try std.testing.expectEqualStrings("ab", try truncate("abc", 10, 2));
    try std.testing.expectEqualStrings("e\u{301}", try truncate("e\u{301}e\u{301}", 10, 1));
    try std.testing.expectEqualStrings("", try truncate("👨‍👩‍👧‍👦", 24, 1));
    try std.testing.expectEqualStrings("short", try truncate("short", 2560, 256));
    try std.testing.expectError(error.InvalidUtf8, truncate("\xff", 1, 1));
}

test "lexicon string counts extended grapheme clusters" {
    try validate("e\u{301}", 3, 1);
    try validate("👨‍👩‍👧‍👦", 25, 1);
    try validate("🇺🇸", 8, 1);

    try std.testing.expectError(
        error.TooManyGraphemes,
        validate("e\u{301}e\u{301}", 6, 1),
    );
}

test "lexicon string enforces bytes independently of graphemes" {
    try std.testing.expectError(error.TooManyBytes, validate("👨‍👩‍👧‍👦", 24, 1));
    try std.testing.expectError(error.InvalidUtf8, validate("\xff", 1, 1));
}

test {
    _ = graphemes;
}
