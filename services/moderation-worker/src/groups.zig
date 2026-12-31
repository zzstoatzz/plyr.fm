const std = @import("std");
const r = @import("runtime.zig");
const b = @import("bsky.zig");
const Request = @import("http.zig").Request;
const S = r.S;
const fmt = r.fmt;
const eq = r.eq;

fn read(method: S, key: S) ![]const r.J {
    var out: std.ArrayList(r.J) = .empty;
    var cursor: S = "";
    for (0..1000) |_| {
        const proof = try b.call(fmt("com.atproto.server.getServiceAuth?aud={s}&lxm={s}", .{ r.encode(try r.need("MODERATION_GROUP_HOST_DID")), method }), null);
        const req = Request{
            .url = fmt("{s}/xrpc/{s}?group={s}&limit=100{s}", .{
                try r.need("MODERATION_GROUP_HOST"),
                method,
                r.encode(try r.need("MODERATION_GROUP_DID")),
                if (cursor.len > 0) fmt("&cursor={s}", .{r.encode(cursor)}) else "",
            }),
            .headers = &.{fmt("Authorization: Bearer {s}", .{try r.required(proof, "token")})},
        };
        const page = try req.json();
        try out.appendSlice(r.a, try r.array(page, key));
        if (r.get(page, "cursor") == .null) return out.items;
        const next = try r.required(page, "cursor");
        if (eq(cursor, next)) return error.InvalidCursor;
        cursor = next;
    }
    return error.TooManyPages;
}

fn keyFor(prefix: S, fields: []const S) S {
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(r.json(fields), &digest, .{});
    return fmt("{s}{s}", .{ prefix, r.base64(&digest, true) });
}

fn delivered(key: S) !bool {
    return eq(try r.one("select event_id from plyr_moderation.herald_cursor where name=$1", &.{key}), "1");
}

fn deliver(key: S, to: S, msg: b.Message) !bool {
    if (try delivered(key)) return true;
    b.send(to, msg) catch |err| {
        // Respect chat preferences for this event. A later request gets a new key.
        if (err == error.ChatRestricted) {
            std.debug.print("group DM skipped by chat settings\n", .{});
            try b.advance(key, "1");
            return true;
        }
        std.debug.print("group DM failed: {s}\n", .{@errorName(err)});
        return false;
    };
    try b.advance(key, "1");
    return true;
}

pub fn notify() !void {
    if (r.env("MODERATION_GROUP_DID", "").len == 0 and r.env("MODERATION_GROUP_HOST", "").len == 0 and r.env("MODERATION_GROUP_HOST_DID", "").len == 0 and r.env("MODERATION_GROUP_URL", "").len == 0) return;
    const url = try r.need("MODERATION_GROUP_URL");
    if (!r.starts(url, "https://")) return error.InsecureUrl;
    const group = try r.need("MODERATION_GROUP_DID");
    const requests = try read("org.atgrp.listJoinRequests", "requests");
    const members = try read("org.atgrp.internal.listMembers", "members");
    var recipients: std.ArrayList(S) = .empty;
    var bot = false;
    for (members) |m| {
        const did = try r.required(r.get(m, "actor"), "did");
        if (!r.starts(did, "did:")) return error.InvalidMember;
        if (eq(did, b.did())) {
            bot = true;
            continue;
        }
        try recipients.append(r.a, did);
    }
    if (!bot) return error.BotNotMember;
    const seed = keyFor("grp:", &.{group});
    const first = !try delivered(seed);
    var active: std.ArrayList(S) = .empty;
    try active.append(r.a, seed);
    var failed = false;
    for (recipients.items) |to| {
        const key = keyFor("grp:", &.{ group, to });
        try active.append(r.a, key);
        if (first) {
            try b.advance(key, "1");
            continue;
        }
        var welcome = b.Message{};
        try welcome.say("You're in the plyr.fm moderation group. ");
        try welcome.add("Open the review queue", fmt("{s}/moderation", .{b.site()}));
        try welcome.say(" or ");
        try welcome.add("review join requests", url);
        if (!try deliver(key, to, welcome)) failed = true;
    }
    try b.advance(seed, "1");
    outer: for (requests) |request| {
        const applicant = try r.required(request, "member");
        const created = try r.required(request, "createdAt");
        for (recipients.items) |to| if (eq(to, applicant)) continue :outer;
        const actor = r.get(request, "actor");
        const handle = if (eq(r.str(actor, "did"), applicant)) r.str(actor, "handle") else "";
        var msg = b.Message{};
        try msg.say(fmt("{s} asked to join the plyr.fm moderation group.", .{if (handle.len > 0) fmt("@{s}", .{handle}) else b.clip(applicant, 300)}));
        const note = b.clip(r.str(request, "message"), 480);
        if (note.len > 0) try msg.say(fmt("\nTheir note: “{s}”", .{note}));
        try msg.say("\n");
        try msg.add("Review and approve in Groups", url);
        for (recipients.items) |to| {
            const key = keyFor("grp:", &.{ group, applicant, created, to });
            try active.append(r.a, key);
            if (!try deliver(key, to, msg)) failed = true;
        }
    }
    // Prune only after both complete snapshots. No names or notes are stored.
    try r.exec("delete from plyr_moderation.herald_cursor where name like 'grp:%' and name not in (select jsonb_array_elements_text($1::jsonb))", &.{r.json(active.items)});
    if (failed) return error.DeliveryFailed;
}
