const std = @import("std");
const r = @import("runtime.zig");
const b = @import("bsky.zig");
const S = r.S;
const eq = r.eq;
const fmt = r.fmt;
const str = r.str;
const get = r.get;
pub const Item = struct { uri: S, title: S, artist: S, url: S, art: S, kind: S };
const Catalog = struct {
    tracks: std.ArrayList(Item) = .empty,
    lists: std.ArrayList(Item) = .empty,
    owners: std.ArrayList(S) = .empty,
    fn collect(self: *Catalog, method: S, did: S) !void {
        const track = eq(method, "listTracks");
        var cursor: S = "";
        for (0..(if (did.len > 0) @as(usize, 1) else 10)) |_| {
            const url = fmt("{s}/xrpc/fm.plyr.unspecced.{s}?limit=50{s}{s}", .{
                r.env("HERALD_APPVIEW_URL", "https://api.plyr.fm"),
                method,
                if (cursor.len > 0) fmt("&cursor={s}", .{r.encode(cursor)}) else "",
                if (did.len > 0) fmt("&artistDid={s}", .{r.encode(did)}) else "",
            });
            const page = try (@import("http.zig").Request{ .url = url }).json();
            var recent = false;
            const entries = try r.array(page, "data");
            if (entries.len == 0) break;
            const flags = try r.query(r.sqlFile("digest_page"), &.{r.json(entries)});
            for (entries, flags) |v, flag| {
                const meta = get(v, "metadata");
                recent = eq(flag[0], "t");
                if (!recent) continue;
                const owner = get(v, if (track) "artist" else "owner");
                if (track) {
                    const access = get(v, "access");
                    if (!eq(r.fallback(str(access, "visibility"), "public"), "public") or get(access, "gate") != .null or get(access, "space_uri") != .null) continue;
                    var ai = false;
                    for (r.items(get(get(v, "moderation"), "account_labels"))) |label| {
                        if (label == .string and eq(label.string, "ai")) ai = true;
                    }
                    if (ai) continue;
                    const artist = try r.required(owner, "did");
                    for (self.owners.items) |o| {
                        if (eq(o, artist)) break;
                    } else try self.owners.append(r.a, artist);
                } else {
                    const count = get(get(v, "metrics"), "available_count");
                    if (count != .integer or count.integer <= 0) continue;
                }
                const uri = try r.required(get(v, "record"), "uri");
                if (eq(flag[1], "t")) continue;
                const profile = get(owner, "profile");
                const kind: S = if (track) "track" else if (eq(str(v, "object"), "album")) "album" else "playlist";
                const target = if (track) &self.tracks else &self.lists;
                for (target.items) |item| {
                    if (eq(uri, item.uri)) break;
                } else try target.append(r.a, .{
                    .uri = uri,
                    .kind = kind,
                    .title = b.clip(if (track) try r.required(meta, "title") else r.fallback(str(meta, "name"), fmt("untitled {s}", .{kind})), 80),
                    .artist = b.clip(r.fallback(str(profile, "display_name"), r.fallback(str(profile, "handle"), "someone")), 40),
                    .url = if (track) fmt("{s}/track/{s}", .{ b.site(), try r.required(v, "id") }) else b.link(uri, kind),
                    .art = str(get(get(v, "media"), "artwork"), "url"),
                });
            }
            cursor = str(page, "next_cursor");
            if (!recent or cursor.len == 0) break;
        }
    }
};

fn finish() !void {
    const pending = try r.query("select day,position,segments from plyr_moderation.herald_digest_replies where posted_at is null order by day,position", &.{});
    for (pending) |row| {
        const parent = try b.latest("digest_reply", row[0]) orelse try b.latest("digest", row[0]) orelse return error.MissingParent;
        var msg = b.Message{};
        for (r.items(try r.parse(row[2]))) |seg| {
            const pair = r.items(seg);
            if (pair.len != 2 or pair[0] != .string) return error.InvalidSegment;
            try msg.add(pair[0].string, if (pair[1] == .string) pair[1].string else null);
        }
        const reply = try b.post(msg, parent, null);
        try r.begin();
        errdefer r.rollback();
        try reply.save("digest_reply", row[0], null);
        try r.exec("update plyr_moderation.herald_digest_replies set posted_at=clock_timestamp() where day=$1 and position=$2", &.{ row[0], row[1] });
        try r.commit();
    }
}

fn enqueue(day: S, pos: *usize, msg: b.Message) !void {
    try r.exec("insert into plyr_moderation.herald_digest_replies(day,position,segments) values($1,$2,$3)", &.{ day, r.num(pos.*), r.json(msg.segments.items) });
    pos.* += 1;
}

fn thread(day: S, pos: *usize, items: []const Item, lists: bool) !void {
    if (items.len == 0) return;
    var msg = b.Message{};
    if (lists) try msg.say("new albums and playlists:\n");
    for (items, 0..) |item, i| {
        try r.exec("insert into plyr_moderation.herald_listed(record_uri,day) values($1,$2) on conflict do nothing", &.{ item.uri, day });
        const line = fmt("{s} · {s}{s}\n", .{ item.title, if (lists) fmt("{s} by ", .{item.kind}) else "", item.artist });
        const display = b.display(item.url, 34);
        if (i > 0) {
            if (r.len(msg.text) + r.len(line) + r.len(display) + 1 > 300) {
                try enqueue(day, pos, msg);
                msg = .{};
            } else try msg.say("\n");
        }
        try msg.say(line);
        try msg.add(display, item.url);
    }
    try enqueue(day, pos, msg);
}

fn names(items: []const Item) !S {
    var list: std.ArrayList(S) = .empty;
    for (items) |item| {
        for (list.items) |name| {
            if (eq(item.artist, name)) break;
        } else try list.append(r.a, item.artist);
    }
    const n = list.items.len;
    if (n == 1) return list.items[0];
    if (n <= 3) return fmt("{s} and {s}", .{ r.join(", ", list.items[0 .. n - 1]), list.items[n - 1] });
    return fmt("{s} and {d} other{s}", .{ r.join(", ", list.items[0..3]), n - 3, if (n == 4) @as(S, "") else "s" });
}

pub fn run() !void {
    if (r.env("AUDD_API_TOKEN", "").len == 0) return;
    try finish();
    const local = try b.local();
    const day = local[0];
    if (r.int(local[1]) < r.int(r.env("HERALD_DIGEST_HOUR", "18")) or try b.latest("digest", day) != null) return;
    var catalog = Catalog{};
    try catalog.collect("listTracks", "");
    try catalog.collect("listPlaylists", "");
    for (catalog.owners.items) |did| try catalog.collect("listAlbums", did);
    const tracks = catalog.tracks.items;
    const lists = catalog.lists.items;
    if (tracks.len + lists.len == 0) return;
    std.mem.reverse(Item, tracks);
    std.mem.reverse(Item, lists);
    var root = b.Message{};
    var image: ?b.Image = null;
    if (tracks.len > 0) {
        try root.say(b.clip(fmt("new on plyr.fm today: {d} {s} from {s}", .{
            tracks.len,
            if (tracks.len == 1) @as(S, "track") else "tracks",
            try names(tracks),
        }), 300));
        var alt = fmt("new on plyr.fm, {s}:", .{local[2]});
        for (tracks) |item| {
            const line = fmt("\n{s} by {s}", .{ item.title, item.artist });
            if (r.len(alt) + r.len(line) > 1900) {
                alt = fmt("{s}\nand more", .{alt});
                break;
            }
            alt = fmt("{s}{s}", .{ alt, line });
        }
        image = .{ .data = try @import("card.zig").render(tracks, local[2]), .alt = alt };
    } else {
        const s: S = if (lists.len > 1) "s" else "";
        try root.say(fmt("new on plyr.fm today: {d} album{s} and playlist{s}", .{ lists.len, s, s }));
    }
    const ref = try b.post(root, null, image);
    try r.begin();
    errdefer r.rollback();
    try ref.save("digest", day, null);
    var pos: usize = 0;
    try thread(day, &pos, tracks, false);
    try thread(day, &pos, lists, true);
    try r.commit();
    try finish();
}
