const std = @import("std");
const r = @import("runtime.zig");
const Request = @import("http.zig").Request;
const S = r.S;
const eq = r.eq;
const fmt = r.fmt;
pub fn site() S {
    return std.mem.trimEnd(u8, r.env("HERALD_SITE_URL", "https://plyr.fm"), "/");
}

pub const default_bot = "did:plc:xnk7t5cvnnvzkmbf7wpss527";

pub fn did() S {
    return r.env("HERALD_DID", default_bot);
}

pub fn clip(v: S, max: usize) S {
    var words = std.mem.tokenizeAny(u8, v, " \r\n\t");
    var list: std.ArrayList(S) = .empty;
    while (words.next()) |w| list.append(r.a, w) catch @panic("allocation failed");
    const text = r.join(" ", list.items);
    return if (r.len(text) <= max) text else fmt("{s}…", .{r.trim(r.cut(text, max - 1))});
}

pub fn display(url: S, max: usize) S {
    return clip(if (r.starts(url, "https://")) url[8..] else if (r.starts(url, "http://")) url[7..] else url, max);
}

pub fn link(uri: S, kind: S) S {
    const track = eq(kind, "track");
    const prefix: S = if (track) "trk_" else if (eq(kind, "album")) "alb_" else "pls_";
    const fallback = fmt("{s}/{s}/{s}{s}", .{ site(), kind, prefix, r.base64(uri, true) });
    if (!r.starts(uri, "at://did:plc:")) return fallback;
    var parts = std.mem.splitScalar(u8, uri["at://did:plc:".len..], '/');
    const plc = parts.next() orelse return fallback;
    const ns = parts.next() orelse return fallback;
    const key = parts.next() orelse return fallback;
    if (plc.len != 24 or parts.next() != null or !eq(ns, if (track) r.env("TRACK_COLLECTION_NSID", "fm.plyr.track") else r.env("LIST_COLLECTION_NSID", "fm.plyr.list")) or key.len == 0 or key.len > 512 or eq(key, ".") or eq(key, "..")) return fallback;
    for (plc) |c| if (!std.ascii.isLower(c) and (c < '2' or c > '7')) return fallback;
    for (key) |c| if (!std.ascii.isAlphanumeric(c) and std.mem.findScalar(u8, "._~-", c) == null) return fallback;
    return fmt("{s}/{s}/{s}{s}.{s}", .{ site(), kind, prefix, plc, key });
}

pub const Message = struct {
    text: S = "",
    facets: std.ArrayList(r.J) = .empty,
    segments: std.ArrayList(r.J) = .empty,
    pub fn add(self: *Message, v: S, url: ?S) !void {
        const start = self.text.len;
        self.text = fmt("{s}{s}", .{ self.text, v });
        try self.segments.append(r.a, try r.parse(r.json(.{ v, url })));
        if (url) |uri| try self.facets.append(r.a, try r.parse(r.json(.{
            .index = .{ .byteStart = start, .byteEnd = self.text.len },
            .features = .{.{ .@"$type" = "app.bsky.richtext.facet#link", .uri = uri }},
        })));
    }
    pub fn say(self: *Message, v: S) !void {
        try self.add(v, null);
    }
};
var session: [16384]u8 = undefined;
var size: usize = 0;
var expires: i64 = 0;
fn token() !S {
    if (size != 0 and r.now() < expires) return session[0..size];
    const login = Request{
        .url = fmt("{s}/xrpc/com.atproto.server.createSession", .{pds()}),
        .body = r.json(.{
            .identifier = try r.need("HERALD_HANDLE"),
            .password = try r.need("HERALD_APP_PASSWORD"),
        }),
    };
    const result = try login.json();
    if (!eq(r.str(result, "did"), did())) return error.WrongBot;
    const jwt = try r.required(result, "accessJwt");
    if (jwt.len > session.len) return error.InvalidSession;
    @memcpy(session[0..jwt.len], jwt);
    size = jwt.len;
    expires = r.now() + 3600;
    return session[0..size];
}

fn pds() S {
    return r.env("HERALD_PDS", "https://bsky.social");
}

pub fn call(method: S, body: ?S) !r.J {
    const auth = fmt("Authorization: Bearer {s}", .{try token()});
    const chat = r.starts(method, "chat.");
    const req = Request{
        .url = fmt("{s}/xrpc/{s}", .{ pds(), method }),
        .body = body,
        .headers = if (chat) &.{ auth, "atproto-proxy: did:web:api.bsky.chat#bsky_chat" } else &.{auth},
        .content_type = if (eq(method, "com.atproto.repo.uploadBlob")) "image/jpeg" else "application/json",
    };
    try r.exec("select 1", &.{});
    return req.json() catch |err| {
        if (err == error.Unauthorized) size = 0;
        return err;
    };
}

pub fn send(recipient: S, msg: Message) !void {
    if (r.dry) {
        std.debug.print("DM {s}\n{s}\n", .{ recipient, msg.text });
        return;
    }
    const result = try call(fmt("chat.bsky.convo.getConvoForMembers?members={s}", .{r.encode(recipient)}), null);
    const id = try r.required(r.get(result, "convo"), "id");
    _ = try call("chat.bsky.convo.sendMessage", r.json(.{
        .convoId = id,
        .message = .{ .text = msg.text, .facets = msg.facets.items },
    }));
}

pub const Ref = struct {
    uri: S,
    cid: S,
    root: S,
    root_cid: S,
    pub fn save(self: Ref, kind: S, subject: S, event: ?S) !void {
        try r.exec("insert into plyr_moderation.herald_posts(kind,subject_uri,event_id,uri,cid,root_uri,root_cid) values($1,$2,$3,$4,$5,$6,$7)", &.{ kind, subject, event, self.uri, self.cid, self.root, self.root_cid });
    }
};

pub fn latest(kind: S, subject: S) !?Ref {
    const rows = try r.query("select uri,cid,root_uri,root_cid from plyr_moderation.herald_posts where kind=$1 and subject_uri=$2 order by id desc limit 1", &.{ kind, subject });
    if (rows.len == 0) return null;
    const t = rows[0];
    return .{ .uri = t[0], .cid = t[1], .root = t[2], .root_cid = t[3] };
}

pub const Image = struct { data: S, alt: S };
pub fn post(msg: Message, parent: ?Ref, image: ?Image) !Ref {
    var uri: S = "at://did:example/app.bsky.feed.post/dry";
    var cid: S = "dry";
    if (r.dry) {
        std.debug.print("post {s}\n", .{msg.text});
    } else {
        var record = try r.parse(r.json(.{
            .@"$type" = "app.bsky.feed.post",
            .langs = .{"en"},
            .createdAt = try r.one("select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')", &.{}),
            .text = msg.text,
            .facets = msg.facets.items,
        }));
        if (parent) |p| try record.object.put(r.a, "reply", try r.parse(r.json(.{
            .root = .{ .uri = p.root, .cid = p.root_cid },
            .parent = .{ .uri = p.uri, .cid = p.cid },
        })));
        if (image) |img| {
            const blob = r.get(try call("com.atproto.repo.uploadBlob", img.data), "blob");
            if (blob != .object) return error.MissingBlob;
            try record.object.put(r.a, "embed", try r.parse(r.json(.{
                .@"$type" = "app.bsky.embed.images",
                .images = .{
                    .{
                        .alt = img.alt,
                        .image = blob,
                        .aspectRatio = .{ .width = 1200, .height = 675 },
                    },
                },
            })));
        }
        const sent = try call("com.atproto.repo.createRecord", r.json(.{ .repo = did(), .collection = "app.bsky.feed.post", .record = record }));
        uri = try r.required(sent, "uri");
        cid = try r.required(sent, "cid");
    }
    return .{ .uri = uri, .cid = cid, .root = if (parent) |p| p.root else uri, .root_cid = if (parent) |p| p.root_cid else cid };
}

pub fn advance(name: S, id: S) !void {
    try r.exec("insert into plyr_moderation.herald_cursor(name,event_id) values($1,$2) on conflict(name) do update set event_id=excluded.event_id,updated_at=clock_timestamp()", &.{ name, id });
}

pub fn cursor(name: S) !S {
    const id = try r.one("select event_id from plyr_moderation.herald_cursor where name=$1", &.{name});
    if (id.len > 0) return id;
    const start = if (eq(name, "uploads")) try r.micros() else if (eq(name, "rules_told_day")) "0" else try r.one("select coalesce(max(id),0) from plyr_moderation.events", &.{});
    try advance(name, start);
    return start;
}

pub fn local() !r.Row {
    return (try r.query("select to_char(t,'YYYY-MM-DD'),extract(hour from t)::int,lower(to_char(t,'Dy · Mon FMDD')) from (select clock_timestamp() at time zone $1 as t) d", &.{r.env("HERALD_TIMEZONE", "America/Chicago")}))[0];
}
