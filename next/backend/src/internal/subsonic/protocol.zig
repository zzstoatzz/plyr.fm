//! The Subsonic wire format: the `subsonic-response` envelope, its error
//! codes, and rendering one response tree as XML (the protocol default), JSON
//! (`f=json`) or JSONP (`f=jsonp`). Protocol errors travel inside a
//! `status="failed"` envelope with HTTP 200, never as HTTP error codes.
//!
//! std-only on purpose: nothing here knows about plyr.fm, so it can move into
//! its own package unchanged.

const std = @import("std");

pub const api_version = "1.16.1";
const xmlns = "http://subsonic.org/restapi";

pub const ErrorCode = enum(u8) {
    generic = 0,
    missing_parameter = 10,
    client_too_old = 20,
    server_too_old = 30,
    wrong_credentials = 40,
    token_auth_unsupported = 41,
    not_authorized = 50,
    trial_expired = 60,
    not_found = 70,
};

pub const Failure = struct {
    code: ErrorCode,
    message: []const u8,
};

pub const Value = union(enum) {
    string: []const u8,
    int: i64,
    boolean: bool,
};

pub const Attr = struct {
    name: []const u8,
    value: Value,
};

/// XML attributes become JSON fields; children become nested elements (XML)
/// or objects (JSON). A `list` child is always a JSON array, even with one or
/// no items, which is what Subsonic's JSON clients decode.
pub const Element = struct {
    attrs: []const Attr = &.{},
    children: []const Child = &.{},
};

pub const Child = struct {
    name: []const u8,
    items: []const Element,
    list: bool = false,
};

pub const Format = enum { xml, json, jsonp };

pub const Server = struct {
    /// the `type` field OpenSubsonic clients show, e.g. "plyr.fm"
    name: []const u8,
    version: []const u8,
};

pub const Rendered = struct {
    body: []const u8,
    content_type: []const u8,
};

pub fn format(f: ?[]const u8) Format {
    const value = f orelse return .xml;
    if (std.mem.eql(u8, value, "json")) return .json;
    if (std.mem.eql(u8, value, "jsonp")) return .jsonp;
    return .xml;
}

/// The envelope around `payload`'s children, rendered in `fmt`. `callback`
/// is the JSONP wrapper; without one, JSONP falls back to plain JSON.
pub fn ok(allocator: std.mem.Allocator, server: Server, fmt: Format, callback: ?[]const u8, payload: []const Child) !Rendered {
    return envelope(allocator, server, fmt, callback, "ok", payload);
}

pub fn failed(allocator: std.mem.Allocator, server: Server, fmt: Format, callback: ?[]const u8, failure: Failure) !Rendered {
    const err = try allocator.alloc(Element, 1);
    err[0] = .{ .attrs = try allocator.dupe(Attr, &.{
        .{ .name = "code", .value = .{ .int = @backingInt(failure.code) } },
        .{ .name = "message", .value = .{ .string = failure.message } },
    }) };
    return envelope(allocator, server, fmt, callback, "failed", &.{.{ .name = "error", .items = err }});
}

fn envelope(allocator: std.mem.Allocator, server: Server, fmt: Format, callback: ?[]const u8, status: []const u8, payload: []const Child) !Rendered {
    const root: Element = .{
        .attrs = &.{
            .{ .name = "status", .value = .{ .string = status } },
            .{ .name = "version", .value = .{ .string = api_version } },
            .{ .name = "type", .value = .{ .string = server.name } },
            .{ .name = "serverVersion", .value = .{ .string = server.version } },
            .{ .name = "openSubsonic", .value = .{ .boolean = true } },
        },
        .children = payload,
    };
    var out: std.ArrayList(u8) = .empty;
    switch (fmt) {
        .xml => {
            try out.appendSlice(allocator, "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<subsonic-response xmlns=\"" ++ xmlns ++ "\"");
            try writeXmlBody(allocator, &out, "subsonic-response", root);
            return .{ .body = try out.toOwnedSlice(allocator), .content_type = "text/xml; charset=utf-8" };
        },
        .json, .jsonp => {
            const wrap = fmt == .jsonp and callback != null and validCallback(callback.?);
            if (wrap) {
                try out.appendSlice(allocator, callback.?);
                try out.append(allocator, '(');
            }
            try out.appendSlice(allocator, "{\"subsonic-response\":");
            try writeJson(allocator, &out, root);
            try out.append(allocator, '}');
            if (wrap) try out.appendSlice(allocator, ");");
            return .{
                .body = try out.toOwnedSlice(allocator),
                .content_type = if (wrap) "application/javascript; charset=utf-8" else "application/json; charset=utf-8",
            };
        },
    }
}

/// a JSONP callback is echoed into a script, so only identifier-ish names pass
fn validCallback(name: []const u8) bool {
    if (name.len == 0 or name.len > 64) return false;
    for (name) |c| if (!(std.ascii.isAlphanumeric(c) or c == '_' or c == '$' or c == '.')) return false;
    return true;
}

/// attributes and children of an element whose `<name` is already written
fn writeXmlBody(allocator: std.mem.Allocator, out: *std.ArrayList(u8), name: []const u8, element: Element) !void {
    for (element.attrs) |attr| {
        try out.append(allocator, ' ');
        try out.appendSlice(allocator, attr.name);
        try out.appendSlice(allocator, "=\"");
        try writeXmlValue(allocator, out, attr.value);
        try out.append(allocator, '"');
    }
    var empty = true;
    for (element.children) |child| if (child.items.len > 0) {
        empty = false;
    };
    if (empty) return out.appendSlice(allocator, "/>");
    try out.append(allocator, '>');
    for (element.children) |child| for (child.items) |item| {
        try out.append(allocator, '<');
        try out.appendSlice(allocator, child.name);
        try writeXmlBody(allocator, out, child.name, item);
    };
    try out.appendSlice(allocator, "</");
    try out.appendSlice(allocator, name);
    try out.append(allocator, '>');
}

fn writeXmlValue(allocator: std.mem.Allocator, out: *std.ArrayList(u8), value: Value) !void {
    switch (value) {
        .string => |text| for (text) |c| switch (c) {
            '&' => try out.appendSlice(allocator, "&amp;"),
            '<' => try out.appendSlice(allocator, "&lt;"),
            '>' => try out.appendSlice(allocator, "&gt;"),
            '"' => try out.appendSlice(allocator, "&quot;"),
            '\n' => try out.appendSlice(allocator, "&#10;"),
            '\r' => try out.appendSlice(allocator, "&#13;"),
            '\t' => try out.appendSlice(allocator, "&#9;"),
            // XML 1.0 has no representation for other control characters
            0...8, 11, 12, 14...31 => {},
            else => try out.append(allocator, c),
        },
        .int => |number| try writeInt(allocator, out, number),
        .boolean => |flag| try out.appendSlice(allocator, if (flag) "true" else "false"),
    }
}

fn writeJson(allocator: std.mem.Allocator, out: *std.ArrayList(u8), element: Element) !void {
    try out.append(allocator, '{');
    var first = true;
    for (element.attrs) |attr| {
        if (!first) try out.append(allocator, ',');
        first = false;
        try writeJsonString(allocator, out, attr.name);
        try out.append(allocator, ':');
        switch (attr.value) {
            .string => |text| try writeJsonString(allocator, out, text),
            .int => |number| try writeInt(allocator, out, number),
            .boolean => |flag| try out.appendSlice(allocator, if (flag) "true" else "false"),
        }
    }
    for (element.children) |child| {
        if (!child.list and child.items.len == 0) continue;
        if (!first) try out.append(allocator, ',');
        first = false;
        try writeJsonString(allocator, out, child.name);
        try out.append(allocator, ':');
        if (child.list) {
            try out.append(allocator, '[');
            for (child.items, 0..) |item, index| {
                if (index > 0) try out.append(allocator, ',');
                try writeJson(allocator, out, item);
            }
            try out.append(allocator, ']');
        } else try writeJson(allocator, out, child.items[0]);
    }
    try out.append(allocator, '}');
}

fn writeJsonString(allocator: std.mem.Allocator, out: *std.ArrayList(u8), text: []const u8) !void {
    try out.append(allocator, '"');
    for (text) |c| switch (c) {
        '"' => try out.appendSlice(allocator, "\\\""),
        '\\' => try out.appendSlice(allocator, "\\\\"),
        '\n' => try out.appendSlice(allocator, "\\n"),
        '\r' => try out.appendSlice(allocator, "\\r"),
        '\t' => try out.appendSlice(allocator, "\\t"),
        0...8, 11, 12, 14...31, 127 => {
            var buffer: [6]u8 = undefined;
            try out.appendSlice(allocator, std.fmt.bufPrint(&buffer, "\\u{x:0>4}", .{c}) catch unreachable);
        },
        else => try out.append(allocator, c),
    };
    try out.append(allocator, '"');
}

fn writeInt(allocator: std.mem.Allocator, out: *std.ArrayList(u8), number: i64) !void {
    var buffer: [24]u8 = undefined;
    try out.appendSlice(allocator, std.fmt.bufPrint(&buffer, "{d}", .{number}) catch unreachable);
}

const testing = std.testing;
const test_server: Server = .{ .name = "plyr.fm", .version = "1" };

test "an empty ok envelope in each format" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const xml = try ok(a, test_server, .xml, null, &.{});
    try testing.expectEqualStrings(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<subsonic-response xmlns=\"http://subsonic.org/restapi\" status=\"ok\" version=\"1.16.1\" type=\"plyr.fm\" serverVersion=\"1\" openSubsonic=\"true\"/>",
        xml.body,
    );
    const json = try ok(a, test_server, .json, null, &.{});
    try testing.expectEqualStrings(
        "{\"subsonic-response\":{\"status\":\"ok\",\"version\":\"1.16.1\",\"type\":\"plyr.fm\",\"serverVersion\":\"1\",\"openSubsonic\":true}}",
        json.body,
    );
    const jsonp = try ok(a, test_server, .jsonp, "cb", &.{});
    try testing.expect(std.mem.startsWith(u8, jsonp.body, "cb({\"subsonic-response\""));
    try testing.expect(std.mem.endsWith(u8, jsonp.body, "});"));
    // a callback that could break out of the call is not echoed
    const unsafe = try ok(a, test_server, .jsonp, "x);alert(1", &.{});
    try testing.expect(std.mem.startsWith(u8, unsafe.body, "{\"subsonic-response\""));
}

test "lists are arrays in JSON and repeated elements in XML" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const a = arena.allocator();
    const songs = [_]Element{
        .{ .attrs = &.{ .{ .name = "id", .value = .{ .string = "a&b" } }, .{ .name = "duration", .value = .{ .int = 61 } } } },
        .{ .attrs = &.{.{ .name = "id", .value = .{ .string = "say \"hi\"\n" } }} },
    };
    const lists = [_]Element{.{ .children = &.{.{ .name = "song", .items = &songs, .list = true }} }};
    const payload = [_]Child{
        .{ .name = "randomSongs", .items = &lists },
        .{ .name = "openSubsonicExtensions", .items = &.{}, .list = true },
    };
    const xml = try ok(a, test_server, .xml, null, &payload);
    try testing.expect(std.mem.indexOf(u8, xml.body, "<randomSongs><song id=\"a&amp;b\" duration=\"61\"/><song id=\"say &quot;hi&quot;&#10;\"/></randomSongs>") != null);
    const json = try ok(a, test_server, .json, null, &payload);
    try testing.expect(std.mem.indexOf(u8, json.body, "\"randomSongs\":{\"song\":[{\"id\":\"a&b\",\"duration\":61},{\"id\":\"say \\\"hi\\\"\\n\"}]},\"openSubsonicExtensions\":[]") != null);
}

test "failures carry the protocol code inside the envelope" {
    var arena = std.heap.ArenaAllocator.init(testing.allocator);
    defer arena.deinit();
    const json = try failed(arena.allocator(), test_server, .json, null, .{ .code = .not_found, .message = "song not found" });
    try testing.expect(std.mem.indexOf(u8, json.body, "\"status\":\"failed\"") != null);
    try testing.expect(std.mem.endsWith(u8, json.body, "\"error\":{\"code\":70,\"message\":\"song not found\"}}}"));
}

test "format follows f, defaulting to xml" {
    try testing.expectEqual(Format.xml, format(null));
    try testing.expectEqual(Format.json, format("json"));
    try testing.expectEqual(Format.jsonp, format("jsonp"));
    try testing.expectEqual(Format.xml, format("yaml"));
}
