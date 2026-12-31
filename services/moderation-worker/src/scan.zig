const std = @import("std");
const r = @import("runtime.zig");
const http = @import("http.zig");
const e = @import("evidence.zig");
const S = r.S;
const eq = r.eq;
const fmt = r.fmt;
const sql = r.sqlFile;
const store = "plyr-next-audio.n8-3e9.workers.dev";
const images = "https://media.plyr.fm/images/";
const day = 86400000000;
const Walk = enum { holds, tracks, covers };

fn tid(uri: S) i64 {
    const key = uri[(std.mem.findScalarLast(u8, uri, '/') orelse return 0) + 1 ..];
    if (key.len != 13 or key[0] > 'j') return 0;
    var value: u64 = 0;
    for (key) |c| value = value << 5 | (std.mem.findScalar(u8, "234567abcdefghijklmnopqrstuvwxyz", c) orelse return 0);
    return @intCast(value >> 10);
}

fn coverUrl(row: r.Row) S {
    if (row[5].len > 0) return fmt(images ++ "{s}?did={s}", .{ row[5], row[2] });
    const url = row[4];
    if (!r.starts(url, "https://") or r.starts(url, "https://images.plyr.fm/") or r.starts(url, "https://pub-7ea7ea9a6f224f4f8c0321a2bb008c5a.r2.dev/")) return "";
    if (std.mem.find(u8, url, "/xrpc/com.atproto.sync.getBlob?")) |i| {
        var parts = std.mem.tokenizeScalar(u8, url[i..], '?');
        _ = parts.next();
        var query = std.mem.tokenizeScalar(u8, parts.next() orelse return url, '&');
        var did: S = "";
        var cid: S = "";
        while (query.next()) |p| {
            if (r.starts(p, "did=")) did = r.replace(r.replace(p[4..], "%3A", ":"), "%3a", ":");
            if (r.starts(p, "cid=")) cid = p[4..];
        }
        if (r.starts(did, "did:") and cid.len > 0) return fmt(images ++ "{s}?did={s}", .{ cid, did });
    }
    return url;
}

fn cover(url: S) ![]const S {
    const sized = if (r.starts(url, images) or r.starts(url, "https://" ++ store ++ "/images/")) fmt("{s}{s}w=1280", .{ url, if (r.has(url, "?")) @as(S, "&") else "?" }) else url;
    const body = try (http.Request{ .url = sized }).send();
    return checkCover(body);
}

pub fn checkCover(body: S) ![]const S {
    const data = try @import("media.zig").sendable(body);
    const content = try r.parse(r.json(.{
        .{
            .type = "text",
            .text = try r.parse(@embedFile("image_scan_prompt.json")),
        },
        .{
            .type = "image",
            .source = .{
                .type = "base64",
                .media_type = data.mime,
                .data = r.base64(data.bytes, false),
            },
        },
    }));
    const v = try http.claude("claude-sonnet-5-5", content, true);
    const safe = r.get(v, "is_safe");
    if (safe != .bool) return error.BadVerdict;
    var cats: std.ArrayList(S) = .empty;
    for (try r.array(v, "violated_categories")) |c| {
        if (c != .string) return error.BadVerdict;
        try cats.append(r.a, c.string);
    }
    const severity = try r.required(v, "severity");
    const reason = try r.required(v, "explanation");
    if (safe.bool) return &.{};
    const lines = try r.a.alloc(S, 1);
    lines[0] = fmt("{s}: {s}: {s}", .{ severity, r.fallback(r.join(", ", cats.items), "policy"), reason });
    return lines;
}

fn measure(url: S) i64 {
    if (@import("root").fixture) return r.int(r.env("FIXTURE_DURATION", "0"));
    const output = r.run(&.{
        "ffprobe",
        "-v",
        "error",
        "-protocol_whitelist",
        "https,tls,tcp",
        "-show_entries",
        "format=duration",
        "-of",
        "csv=p=0",
        url,
    }) catch return 0;
    const v = std.fmt.parseFloat(f64, r.trim(output)) catch return 0;
    return if (std.math.isFinite(v) and v > 0) @intFromFloat(@ceil(@min(v, 10800))) else 0;
}

const Scan = struct { lines: ?[]const S = null, hold: bool = false };
fn fingerprint(row: r.Row) !Scan {
    const measured = measure(row[4]);
    const charge = @min(10800, if (measured > 0) measured else @max(600, r.int(row[9])));
    const heard = if (measured > 0) charge else 10800;
    const stride: i64 = if (charge <= 600) 1 else if (charge <= 1800) 2 else 3;
    const chunks = @divTrunc(heard + 12 * stride - 1, 12 * stride);
    const spent = try r.query("select granted,retry_at_us from plyr_quota.spend('scan_seconds',$1,$2)", &.{ row[2], r.num(charge) });
    if (spent.len == 0 or !eq(spent[0][0], "t")) return .{ .hold = true };
    errdefer r.exec("select plyr_quota.release('scan_seconds',$1,$2,$3)", &.{ row[2], r.num(charge), spent[0][1] }) catch {};
    const req = http.Request{
        .url = "https://enterprise.audd.io/",
        .timeout = 180,
        .content_type = "application/x-www-form-urlencoded",
        .body = fmt("api_token={s}&url={s}&accurate_offsets=1&limit={d}{s}", .{
            r.encode(try r.need("AUDD_API_TOKEN")),
            r.encode(row[4]),
            chunks,
            if (stride > 1) fmt("&every=1&skip={d}", .{stride - 1}) else "",
        }),
    };
    return .{ .lines = try e.evidence(try req.json(), stride, &.{ row[6], row[7], row[11] }) };
}

fn advance(w: Walk, row: r.Row) !void {
    if (w != .holds) try r.exec(sql("advance"), &.{ row[if (w == .covers) @as(usize, 6) else 5], row[0], @tagName(w) });
}

fn failed(w: Walk, row: r.Row, err: anyerror) !void {
    if (err == error.Database or err == error.ConnectionLost or err == error.Timeout or err == error.Stopping) return err;
    std.debug.print("{s} scan failed: {s}\n", .{ @tagName(w), @errorName(err) });
    try r.begin();
    errdefer r.rollback();
    const n = r.int(if (w == .holds) try r.one(sql("count_hold_attempt"), &.{row[0]}) else try r.one(sql("count_attempt"), &.{@tagName(w)}));
    if (n < 3 and !(w == .tracks and !r.starts(row[4], "https://" ++ store ++ "/"))) {
        try r.commit();
        return error.RetryNextPass;
    }
    if (w == .holds) try r.exec("delete from plyr_moderation.scan_holds where record_uri=$1", &.{row[0]});
    try advance(w, row);
    try r.exec(sql("insert_unscanned"), &.{
        row[0],
        fmt("its {s} couldn't be checked after {d} {s}", .{
            if (w == .covers) @as(S, "cover") else "audio",
            n,
            if (n == 1) @as(S, "try") else "tries",
        }),
    });
    try r.commit();
}

fn process(w: Walk, row: r.Row) !void {
    const uri = row[0];
    const did = row[2];
    const url = if (w == .covers) coverUrl(row) else row[4];
    var scan = Scan{};
    var fresh = false;
    var counted = false;
    var burst: S = "";
    const now = try r.micros();
    if (w == .covers) {
        if (url.len > 0 and (try r.one("select 1 from plyr_moderation.image_scans where record_uri=$1 and image_url=$2", &.{ uri, url })).len == 0)
            scan.lines = cover(url) catch |err| return failed(w, row, err);
    } else {
        const known = try r.query("select audio_url from plyr_moderation.uploads where record_uri=$1", &.{uri});
        fresh = w == .tracks and known.len == 0;
        const changed = known.len > 0 and !eq(known[0][0], url);
        const since = r.int(now) - day;
        counted = fresh and (if (row[12].len > 0) r.int(row[12]) else tid(uri)) > since;
        if (counted) {
            const volume = 1 + r.int(try r.one(sql("count_uploads"), &.{ did, r.num(since), uri }));
            if ((volume == 20 or volume == 100 or volume == 500) and volume > r.int(try r.one(sql("flagged_step"), &.{did}))) burst = fmt("{d} tracks in a day", .{volume});
        }
        const host = hostOf(url);
        const legacy = eq(host, "audio.plyr.fm") or eq(host, "api.plyr.fm");
        const elsewhere = host.len > 0 and !eq(row[13], "t") and (counted or w == .holds or ((fresh or changed) and !legacy));
        if (!eq(row[8], "t") and (eq(host, store) or elsewhere)) scan = fingerprint(row) catch |err| return failed(w, row, err);
    }
    try r.begin();
    errdefer r.rollback();
    if (scan.lines) |lines| {
        if (lines.len > 0) try r.exec(sql("insert_flag"), &.{
            uri,
            "flagged_by_scan",
            if (w == .covers) "scan:cover" else "scan:audd",
            r.cut(r.join("\n", lines), 2000),
        });
        try r.exec(if (w == .covers) sql("insert_image_scan") else sql("insert_scan"), &.{ uri, row[1], url, r.num(lines.len) });
        if (w != .covers) try r.exec("select plyr_quota.record_outcome($1,$2)", &.{ did, if (lines.len == 0) "true" else "false" });
    }
    if (burst.len > 0) try r.exec(sql("insert_flag"), &.{ did, "flagged_by_rule", "rule:volume", burst });
    if (fresh) try r.exec(sql("record_upload"), &.{ uri, did, now, if (counted) "true" else "false" });
    if (w != .covers) {
        if (scan.hold) try r.exec(sql("hold"), &.{ uri, did }) else {
            try r.exec("delete from plyr_moderation.scan_holds where record_uri=$1", &.{uri});
            if (url.len > 0 and !eq(row[13], "t")) try r.exec(sql("settle_audio"), &.{ url, uri });
        }
    }
    try advance(w, row);
    try r.commit();
}

fn hostOf(url: S) S {
    const u = std.Uri.parse(url) catch return "";
    if (!std.ascii.eqlIgnoreCase(u.scheme, "https")) return "";
    const host = u.host orelse return "";
    return std.ascii.allocLowerString(r.a, host.toRawMaybeAlloc(r.a) catch return "") catch return "";
}

fn page(w: Walk) !bool {
    var page_arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
    defer page_arena.deinit();
    const parent = r.a;
    r.a = page_arena.allocator();
    defer r.a = parent;
    const track = r.env("TRACK_COLLECTION_NSID", "fm.plyr.track");
    const now = try r.micros();
    const settled = r.num(r.int(now) - 120000000);
    const rows = if (w == .holds) blk: {
        try r.exec(sql("drop_gone_holds"), &.{track});
        break :blk try r.query(comptime sql("ready") ++ sql("select_held"), &.{ track, now, "50" });
    } else blk: {
        try r.exec(sql("start_cursor"), &.{
            @tagName(w),
            if (w == .tracks) r.env("OSPREY_START_AT_US", now) else r.env("OSPREY_COVERS_START_AT_US", now),
        });
        const pos = (try r.query("select indexed_at_us,record_uri from plyr_moderation.rule_cursors where name=$1", &.{@tagName(w)}))[0];
        break :blk if (w == .covers) try r.query(sql("select_covers"), &.{
            track,
            r.env("LIST_COLLECTION_NSID", "fm.plyr.list"),
            pos[0],
            pos[1],
            settled,
            "50",
        }) else try r.query(comptime sql("ready") ++ sql("select_tracks"), &.{ track, pos[0], pos[1], settled, "50" });
    };
    for (rows) |row| {
        try r.check();
        var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
        defer arena.deinit();
        const prev = r.a;
        r.a = arena.allocator();
        defer r.a = prev;
        try process(w, row);
    }
    return rows.len == 50;
}

pub fn run() !void {
    if (r.dry) {
        std.debug.print("dry run skips paid scans\n", .{});
        return;
    }
    var active = [_]bool{ true, true, true };
    var retry = false;
    while (active[0] or active[1] or active[2]) {
        for ([_]Walk{ .holds, .tracks, .covers }, 0..) |w, i| {
            if (!active[i]) continue;
            active[i] = false;
            if (w != .covers and r.env("AUDD_API_TOKEN", "").len == 0) continue;
            if (w == .covers and r.env("ANTHROPIC_API_KEY", "").len == 0) continue;
            active[i] = page(w) catch |err| switch (err) {
                error.RetryNextPass => {
                    retry = true;
                    continue;
                },
                else => return err,
            };
        }
    }
    if (retry) return error.RetryNextPass;
}
