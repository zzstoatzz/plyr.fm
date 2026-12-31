const r = @import("runtime.zig");
const std = @import("std");
const S = r.S;
const Handle = *anyopaque;
extern fn curl_easy_init() ?Handle;
extern fn curl_easy_cleanup(Handle) void;
extern fn curl_easy_setopt(Handle, c_int, ...) c_int;
extern fn curl_easy_getinfo(Handle, c_int, ...) c_int;
extern fn curl_easy_perform(Handle) c_int;
extern fn curl_slist_append(?Handle, [*:0]const u8) ?Handle;
extern fn curl_slist_free_all(?Handle) void;
const Buffer = struct {
    data: std.ArrayList(u8) = .empty,
    limit: usize,
    fn write(ptr: [*]const u8, size: usize, n: usize, self: *Buffer) callconv(.c) usize {
        const count = size * n;
        if (count > self.limit - self.data.items.len) return 0;
        self.data.appendSlice(r.a, ptr[0..count]) catch return 0;
        return count;
    }
};

fn option(h: Handle, key: c_int, val: anytype) !void {
    if (curl_easy_setopt(h, key, val) != 0) return error.CurlOption;
}

pub const Request = struct {
    url: S,
    body: ?S = null,
    headers: []const S = &.{},
    content_type: S = "application/json",
    limit: usize = 10_000_000,
    timeout: c_long = 30,
    pub fn send(req: Request) !S {
        try r.check();
        const h = curl_easy_init() orelse return error.Curl;
        defer curl_easy_cleanup(h);
        var buf = Buffer{ .limit = req.limit };
        var list: ?Handle = null;
        defer curl_slist_free_all(list);
        var url = req.url;
        // The fixture build routes every request to a loopback server.
        if (@import("root").fixture) {
            if (!r.starts(url, "http://127.0.0.1:")) {
                const port = try r.need("FIXTURE_PORT");
                url = r.fmt("http://127.0.0.1:{d}/{s}", .{ try std.fmt.parseInt(u16, port, 10), url });
            }
        } else if (!r.starts(url, "https://")) return error.InsecureUrl;
        try option(h, 10002, r.z(url).ptr); // CURLOPT_URL
        try option(h, 10018, "plyr.fm-moderation/1.0 (+https://plyr.fm)".ptr);
        try option(h, 13, req.timeout);
        try option(h, 78, @as(c_long, 10));
        try option(h, 20011, &Buffer.write);
        try option(h, 10001, &buf);
        if (req.body) |body| {
            try option(h, 60, @as(c_long, @intCast(body.len)));
            try option(h, 10015, body.ptr);
            list = curl_slist_append(list, r.z(r.fmt("Content-Type: {s}", .{req.content_type})).ptr) orelse return error.Curl;
        }
        for (req.headers) |line| {
            if (r.has(line, "\n") or r.has(line, "\r")) return error.InvalidHeader;
            list = curl_slist_append(list, r.z(line).ptr) orelse return error.Curl;
        }
        if (list != null) try option(h, 10023, list);
        if (curl_easy_perform(h) != 0) return error.Transport;
        var status: c_long = 0;
        if (curl_easy_getinfo(h, 0x200002, &status) != 0) return error.Curl;
        if (status == 400 and r.has(req.url, "/xrpc/chat.bsky.convo.")) {
            const reply = r.parse(buf.data.items) catch return error.Http;
            if (r.eq(r.str(reply, "error"), "NotFollowedBySender")) return error.ChatRestricted;
        }
        if (status == 503) return error.Unavailable;
        if (status == 401) return error.Unauthorized;
        if (status < 200 or status >= 300) {
            std.debug.print("http {d}\n", .{status});
            return error.Http;
        }
        return buf.data.items;
    }
    pub fn json(req: Request) !r.J {
        return r.parse(try req.send());
    }
};

pub fn claude(model: S, content: r.J, cover: bool) !r.J {
    const schema = try r.parse(if (cover) @embedFile("image_scan_schema.json") else @embedFile("triage_schema.json"));
    const req = Request{
        .url = "https://api.anthropic.com/v1/messages",
        .timeout = 180,
        .headers = &.{
            r.fmt("x-api-key: {s}", .{try r.need("ANTHROPIC_API_KEY")}),
            "anthropic-version: 2023-06-01",
            "anthropic-beta: server-side-fallback-2026-07-01",
        },
        .body = r.json(.{
            .model = model,
            .max_tokens = if (cover) @as(u32, 4096) else 16000,
            .fallbacks = "default",
            .output_config = .{
                .effort = if (cover) @as(S, "low") else "medium",
                .format = .{ .type = "json_schema", .schema = schema },
            },
            .messages = .{.{ .role = "user", .content = content }},
        }),
    };
    const response = try req.json();
    if (!r.eq(r.str(response, "stop_reason"), "end_turn")) return error.Incomplete;
    for (try r.array(response, "content")) |block| {
        if (r.eq(r.str(block, "type"), "text")) return r.parse(try r.required(block, "text"));
    }
    return error.MissingText;
}
