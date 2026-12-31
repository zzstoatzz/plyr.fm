const std = @import("std");
const r = @import("runtime.zig");
const b = @import("bsky.zig");
const S = r.S;
const fmt = r.fmt;
const eq = r.eq;
const sql = r.sqlFile;
const queued = "{reported,flagged_by_scan,flagged_by_rule}";
const announced = "{label_applied,label_negated,override_exclude,override_allow,override_clear}";
fn noun(uri: S, list: S) S {
    if (r.starts(uri, "did:")) return "account";
    if (r.has(uri, ".track/")) return "track";
    if (r.has(uri, ".list/")) return if (eq(list, "album")) "album" else "playlist";
    if (r.has(uri, ".comment/")) return "comment";
    return "record";
}

fn article(n: S) S {
    return if (n[0] == 'a') "an" else "a";
}

fn publish(t: r.Row) !void {
    const uri = t[1];
    const action = t[2];
    const label = t[4];
    const parent = try b.latest("decision", uri);
    const allow = eq(action, "override_allow");
    const clear = eq(action, "override_clear");
    if ((allow or clear) and parent == null) return;
    const n = noun(uri, if (r.has(uri, ".list/")) try r.one("select list_type from plyr_index.list_records where record_uri=$1", &.{uri}) else "");
    var headline: S = undefined;
    var change: S = "";
    if (eq(action, "label_applied")) {
        headline = fmt("labeled {s} {s}: {s}", .{ article(n), n, label });
        change = r.str(try r.parse(@embedFile("decisions_applied.json")), label);
    } else if (eq(action, "label_negated")) {
        headline = fmt("withdrew the {s} label from this {s}", .{ label, n });
        change = r.str(try r.parse(@embedFile("decisions_negated.json")), label);
    } else if (eq(action, "override_exclude")) {
        headline = fmt("removed {s} {s} from discovery", .{ article(n), n });
        change = r.str(try r.parse(@embedFile("decisions_excluded.json")), n);
    } else if (allow) {
        headline = fmt("cleared this {s}", .{n});
        change = "a copyright label no longer keeps it out of discovery and radio";
    } else if (clear and eq(t[5], "override_exclude")) {
        headline = fmt("withdrew the removal of this {s}", .{n});
        change = "it shows in feeds, search and radio again, unless a label keeps it out";
    } else if (clear and eq(t[5], "override_allow")) {
        headline = fmt("withdrew the clearance of this {s}", .{n});
        change = "a copyright label on it keeps it out of discovery and radio again";
    } else if (clear) {
        headline = fmt("withdrew the earlier decision on this {s}", .{n});
    } else return error.Private;
    const policy: S = if (eq(label, "sexual") or eq(label, "porn")) "https://docs.plyr.fm/sensitive-content" else if (eq(label, "ai")) "https://docs.plyr.fm/moderation#ai-generated-audio" else "https://docs.plyr.fm/moderation";
    const url = if (eq(n, "track") or eq(n, "album") or eq(n, "playlist")) b.link(uri, n) else "";
    var msg = b.Message{};
    try msg.say(headline);
    if (change.len > 0) try msg.say(fmt("\nwhat changes: {s}", .{change}));
    const remaining = 300 -| (r.len(msg.text) + r.len(b.display(policy, 60)) + 1 + (if (url.len > 0) r.len(b.display(url, 34)) + 1 else 0) + 6);
    const reason = r.trim(r.cut(r.trim(r.replace(t[3], "_", " ")), @min(120, remaining)));
    if (reason.len > 0) try msg.say(fmt("\nwhy: {s}", .{reason}));
    if (url.len > 0) {
        try msg.say("\n");
        try msg.add(b.display(url, 34), url);
    }
    try msg.say("\n");
    try msg.add(b.display(policy, 60), policy);
    const ref = try b.post(msg, parent, null);
    try ref.save("decision", uri, t[0]);
}

pub fn decisions() !void {
    var id = try b.cursor("decisions");
    while (true) {
        const rows = try r.query(sql("events_after"), &.{ id, announced, "10", "50" });
        for (rows) |t| {
            try r.check();
            try r.begin();
            errdefer r.rollback();
            try publish(t);
            id = t[0];
            try b.advance("decisions", id);
            try r.commit();
        }
        if (rows.len < 50) return;
    }
}

fn operators(msg: b.Message) !void {
    const default_ops: S = if (eq(b.did(), b.default_bot)) "did:plc:xbtmt2zjwlrfegqvch7fboei" else "";
    var ids = std.mem.tokenizeScalar(u8, r.env("HERALD_MODERATOR_DIDS", default_ops), ',');
    while (ids.next()) |did| {
        const recipient = r.trim(did);
        if (recipient.len > 0) try b.send(recipient, msg);
    }
}

fn why(t: r.Row) !S {
    const note = r.trim(t[5]);
    if (eq(t[2], "reported")) {
        const label = r.fallback(r.str(try r.parse(@embedFile("queue_reasons.json")), t[4]), "something else");
        return fmt("{s} · {s}", .{ label, if (note.len > 0) fmt("\"{s}\"", .{b.clip(note, 140)}) else "no note" });
    }
    var lines = std.mem.tokenizeAny(u8, note, "\n\r");
    const first = b.clip(lines.next() orelse "", 140);
    if (eq(t[3], "scan:cover")) return if (first.len == 0) "the cover check flagged it" else fmt("cover: {s}", .{first});
    if (eq(t[3], "rule:volume") and first.len > 0) return fmt("uploaded {s}", .{first});
    if (eq(t[2], "flagged_by_scan")) {
        if (first.len == 0) return "matched a recording";
        const title = if (std.mem.find(u8, first, " - ")) |pos| fmt("{s} – {s}", .{ first[0..pos], first[pos + 3 ..] }) else first;
        return fmt("sounds like {s}", .{title});
    }
    return r.fallback(first, "flagged automatically");
}

const Entry = struct {
    t: r.Row,
    reports: usize = 0,
    fn line(self: Entry, msg: *b.Message, single: bool) !void {
        const t = self.t;
        const n = noun(t[1], t[9]);
        const review = fmt("{s}/moderation?item={s}", .{ b.site(), r.encode(t[1]) });
        const what = fmt("{s} {s}", .{ article(n), n });
        const report = self.reports > 0;
        const cover = eq(t[3], "scan:cover");
        const scan = eq(t[2], "flagged_by_scan");
        if (single) {
            const intro = if (report) fmt("{s} reported {s}: ", .{
                if (self.reports > 1) fmt("{d} people", .{self.reports}) else r.fallback(t[8], "someone"),
                what,
            }) else if (cover) fmt("the cover check flagged {s}: ", .{what}) else if (scan) fmt("{s} may be someone else's recording: ", .{what}) else fmt("please check {s}: ", .{what});
            try msg.say(intro);
        } else {
            const kind: S = if (self.reports > 1) fmt("{d} reports", .{self.reports}) else if (report) "reported" else if (cover) "cover check" else if (scan) "recording match" else "flagged";
            try msg.say(fmt("\n· {s}: ", .{kind}));
        }
        const account = eq(n, "account");
        try msg.add(b.clip(r.fallback(t[6], if (account) "an account" else "something that was deleted"), 80), review);
        if (!account and t[7].len > 0) try msg.say(fmt(" by {s}", .{b.clip(t[7], 80)}));
        if (single) {
            try msg.say(fmt("\n{s}{s}\n", .{
                try why(t),
                if (eq(t[3], "rule:volume")) @as(S, ", which can mean spam or ai-generated audio") else "",
            }));
            if (t[11].len > 0) try msg.say(fmt("{s}\n", .{b.clip(t[11], 280)}));
            try msg.add("review it", review);
        } else {
            try msg.say(fmt(" ({s})", .{try why(t)}));
            if (t[11].len > 0) try msg.say(fmt("\n  {s}", .{b.clip(t[11], 140)}));
        }
    }
};

fn notify(rows: r.Rows) !void {
    var entries: std.ArrayList(Entry) = .empty;
    for (rows) |t| {
        if (!eq(t[10], "t")) continue;
        const entry = for (entries.items) |*item| {
            if (eq(item.t[1], t[1])) break item;
        } else blk: {
            try entries.append(r.a, .{ .t = t });
            break :blk &entries.items[entries.items.len - 1];
        };
        if (eq(t[2], "reported")) {
            entry.reports += 1;
            entry.t = t;
        } else if (entry.reports == 0) entry.t = t;
    }
    const n = entries.items.len;
    if (n == 0) return;
    var shown = @min(5, n);
    while (shown > 0) : (shown -= 1) {
        var msg = b.Message{};
        if (n > 1) try msg.say(fmt("{d} new to look at", .{n}));
        for (entries.items[0..shown]) |entry| try entry.line(&msg, n == 1);
        if (n > shown) try msg.say(fmt("\n· and {d} more", .{n - shown}));
        if (n > 1) {
            try msg.say("\n");
            try msg.add("open the queue", fmt("{s}/moderation", .{b.site()}));
        }
        if (r.len(msg.text) <= 950 or shown == 1) return operators(msg);
    }
}

pub fn queue() !void {
    var id = try b.cursor("queue");
    while (true) {
        const rows = try r.query(sql("queue_entries_after"), &.{ id, queued, "10", "50" });
        if (rows.len == 0) return;
        try notify(rows);
        id = rows[rows.len - 1][0];
        try b.advance("queue", id);
        if (rows.len < 50) return;
    }
}

pub fn daily() !void {
    var last = r.int(try b.cursor("rules_told"));
    const local = try b.local();
    const day = r.replace(local[0], "-", "");
    if (r.int(local[1]) < r.int(r.env("HERALD_RULES_HOUR", "9")) or r.int(try b.cursor("rules_told_day")) >= r.int(day)) return;
    const rows = try r.query(sql("rule_closings_after"), &.{ r.num(last), "10" });
    if (rows.len > 0) {
        const waiting = r.int(try r.one(sql("waiting_count"), &.{"{reported,flagged_by_scan,flagged_by_rule,reopened}"}));
        var total: i64 = 0;
        for (rows) |t| {
            last = @max(last, r.int(t[2]));
            total += r.int(t[1]);
        }
        var msg = b.Message{};
        if (waiting > 0) {
            try msg.say(fmt("{d} flagged item{s} your review: ", .{ waiting, if (waiting == 1) @as(S, " needs") else "s need" }));
            try msg.add("open the queue", fmt("{s}/moderation", .{b.site()}));
        } else try msg.say("nothing needs your review.");
        const phrase: S = if (waiting > 0) (if (total == 1) "other was" else "others were") else if (total == 1) "flagged item was" else "flagged items were";
        try msg.say(fmt("\n\n{d} {s} checked and closed automatically since yesterday:", .{ total, phrase }));
        const words = try r.parse(@embedFile("queue_rule_words.json"));
        for (rows) |t| {
            const forms = r.items(r.get(words, t[0]));
            const line = if (forms.len == 2) forms[@intFromBool(!eq(t[1], "1"))].string else fmt("closed by the {s} rule", .{r.replace(t[0], "_", " ")});
            try msg.say(fmt("\n· {s} {s}", .{ t[1], line }));
        }
        try msg.say("\n");
        try msg.add("see what was closed", fmt("{s}/moderation?show=done", .{b.site()}));
        try operators(msg);
    }
    try r.begin();
    errdefer r.rollback();
    try b.advance("rules_told", r.num(last));
    try b.advance("rules_told_day", day);
    try r.commit();
}

pub fn uploads() !void {
    const rows = try r.query(sql("uploads_after"), &.{
        try b.cursor("uploads"),
        "{did:plc:mztj7zist7lpmn535vyd535u,did:plc:okjj4uukiw5mzizt34xlso7p}",
    });
    const n = rows.len;
    if (n == 0) return;
    var msg = b.Message{};
    try msg.say(if (n == 1) "new track: " else fmt("{d} new tracks", .{n}));
    for (rows, 0..) |t, i| {
        const title = b.clip(t[1], 80);
        const artist = b.clip(t[2], 80);
        const tail = fmt("\n· and {d} more", .{n - i});
        if (i > 0 and r.len(msg.text) + r.len(title) + r.len(artist) + 7 + (if (i + 1 < n) r.len(tail) else 0) > 950) {
            try msg.say(tail);
            break;
        }
        if (n > 1) try msg.say("\n· ");
        try msg.add(title, b.link(t[0], "track"));
        try msg.say(fmt(" by {s}", .{artist}));
    }
    try operators(msg);
    try b.advance("uploads", rows[n - 1][3]);
}
