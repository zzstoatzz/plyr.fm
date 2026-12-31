const std = @import("std");
const r = @import("runtime.zig");
const e = @import("evidence.zig");
const aliases = @import("aliases.zig");
const S = r.S;
const eq = r.eq;
const fmt = r.fmt;
const str = r.str;
const sql = r.sqlFile;
const opening = "{reported,flagged_by_scan,flagged_by_rule,reopened}";
const closing = "{acknowledged,override_allow,override_exclude}";
const Verdict = struct { rule: S = "none", action: S = "hand_off", mode: S = "on", note: S };
const Review = struct {
    pending: r.Row,
    owner: S,
    prefix: S,
    info: r.Row,
    events: r.Rows,
    kind: S,
    heard: std.ArrayList(e.Heard) = .empty,
    foreign: std.ArrayList(e.Heard) = .empty,
    others: std.ArrayList(e.Heard) = .empty,
    length: i64,
    scan: bool = true,
    volume: bool = true,
    repeated: bool = true,
    closable: bool = true,
    reopened: bool = false,

    fn load(p: r.Row) !Review {
        const uri = p[0];
        var parts = std.mem.tokenizeScalar(u8, if (r.starts(uri, "at://")) uri[5..] else uri, '/');
        const owner = parts.next() orelse return error.InvalidUri;
        const ns = parts.next() orelse "";
        const kind: S = if (r.starts(uri, "did:")) "account" else if (std.mem.endsWith(u8, ns, ".track")) "track" else if (std.mem.endsWith(u8, ns, ".list")) "list" else if (std.mem.endsWith(u8, ns, ".comment")) "comment" else "other";
        const prefix = fmt("at://{s}/%", .{owner});
        const info = (try r.query(sql("describe"), &.{ uri, owner }))[0];
        const events = try r.query(sql("openings"), &.{ uri, p[1], p[2], opening });
        if (events.len == 0) return error.MissingOpening;
        var x = Review{
            .pending = p,
            .info = info,
            .owner = owner,
            .kind = kind,
            .events = events,
            .prefix = prefix,
            .length = r.int(info[5]),
        };
        const decided = try r.query(sql("decided"), &.{ uri, p[1] });
        var cleared: std.ArrayList(S) = .empty;
        for (try r.query(sql("allowed_heard"), &.{ prefix, uri })) |row| {
            var lines = std.mem.tokenizeScalar(u8, row[0], '\n');
            while (lines.next()) |line| {
                if (e.Heard.parse(r.trim(line))) |h| try cleared.append(r.a, h.artist);
            }
        }
        for (events) |o| {
            x.reopened = x.reopened or eq(o[1], "reopened");
            x.scan = x.scan and eq(o[1], "flagged_by_scan") and eq(o[2], "scan:audd");
            x.volume = x.volume and eq(o[1], "flagged_by_rule") and eq(o[2], "rule:volume");
            x.closable = x.closable and (eq(o[1], "flagged_by_scan") or eq(o[1], "flagged_by_rule")) and !eq(o[2], "rule:unscanned");
            x.repeated = x.repeated and eq(o[1], "reported") and r.trim(o[4]).len == 0 and for (decided) |row| {
                if (eq(row[0], o[3])) break true;
            } else false;
            if (!eq(o[2], "scan:audd")) continue;
            var lines = std.mem.tokenizeScalar(u8, o[4], '\n');
            while (lines.next()) |line| {
                const h = e.Heard.parse(r.trim(line)) orelse continue;
                try x.heard.append(r.a, h);
                if (r.int(info[5]) == 0) x.length = @max(x.length, h.end);
                if (e.own(h.artist, info[2..5])) continue;
                try x.foreign.append(r.a, h);
                for (cleared.items) |artist| {
                    if (std.ascii.eqlIgnoreCase(artist, h.artist)) break;
                } else try x.others.append(r.a, h);
            }
        }
        return x;
    }
    fn mix(x: *const Review) bool {
        if (!x.scan or !eq(x.kind, "track") or x.length < 1200 or x.foreign.items.len < 2) return false;
        const first = x.foreign.items[0];
        var distinct = false;
        for (x.foreign.items) |h| {
            if (h.duration() * 4 >= x.length) return false;
            if (!std.ascii.eqlIgnoreCase(first.artist, h.artist) or !std.ascii.eqlIgnoreCase(first.title, h.title)) distinct = true;
        }
        return distinct;
    }
    fn fits(x: *const Review, name: S) !bool {
        if (eq(name, "gone")) return !eq(x.kind, "other") and !eq(x.kind, "account") and eq(x.info[0], "f");
        if (eq(name, "own_work")) return x.scan and x.heard.items.len > 0 and x.foreign.items.len == 0;
        if (eq(name, "allowed_before")) return x.scan and x.heard.items.len > 0 and x.others.items.len == 0;
        if (eq(name, "labelled_ai")) return x.volume and eq(x.kind, "account") and eq(try r.one(sql("labelled_ai"), &.{x.owner}), "t");
        if (eq(name, "already_decided")) return x.repeated;
        if (eq(name, "mix")) return x.mix();
        if (eq(name, "full_copy")) {
            if (!x.scan or !eq(x.kind, "track") or x.length <= 0 or eq(try r.one(sql("owner_allowed"), &.{x.prefix}), "t")) return false;
            for (x.others.items) |h| if (h.duration() * 10 >= x.length *| 9) return true;
            return false;
        }
        return error.UnknownRule;
    }
    fn why(x: *const Review) !S {
        if (x.reopened) return "a person reopened it";
        var reports: usize = 0;
        var last: r.Row = &.{};
        for (x.events) |o| {
            if (eq(o[1], "reported")) {
                reports += 1;
                last = o;
            }
        }
        if (reports > 0) {
            const label = r.fallback(str(try r.parse(@embedFile("rules_reasons.json")), last[3]), "something else");
            var lines = std.mem.tokenizeAny(u8, r.trim(last[4]), "\r\n");
            return fmt("reported for {s}{s}{s}", .{
                label,
                if (lines.next()) |note| fmt(": \"{s}\"", .{r.cut(note, 120)}) else "",
                if (reports > 1) fmt(" ({d} reports)", .{reports}) else "",
            });
        }
        const others = x.others.items;
        if (others.len > 0) {
            var top = others[0];
            for (others) |h| {
                if (h.duration() > top.duration()) top = h;
            }
            return fmt("{s} – {s} plays for {s} of {s}{s}", .{
                top.artist,
                top.title,
                clock(top.duration()),
                clock(x.length),
                if (others.len > 1) fmt(", and {d} more", .{others.len - 1}) else "",
            });
        }
        const newest = x.events[x.events.len - 1];
        if (eq(newest[2], "scan:cover")) return "the cover check flagged its cover";
        if (eq(newest[2], "rule:volume")) return "lots of uploads from one account at once";
        if (eq(newest[2], "rule:unscanned")) return fmt("{s}, so nothing has checked it", .{r.fallback(newest[4], "it could not be checked")});
        return "flagged automatically; no rule covers it";
    }
    fn describe(x: *const Review) !S {
        const t = x.info;
        const uri = x.pending[0];
        var lines: std.ArrayList(S) = .empty;
        try lines.append(r.a, fmt("subject: {s} ({s})\ntitle: {s}\ncredited artist: {s}\nuploader: {s} (@{s})\nlength: {s} seconds\nwhy it is in the queue:", .{
            uri,
            x.kind,
            r.fallback(t[1], "-"),
            r.fallback(t[2], "-"),
            r.fallback(t[4], "-"),
            r.fallback(t[3], "?"),
            r.fallback(t[5], "?"),
        }));
        for (x.events) |o| try lines.append(r.a, fmt("  {s} by {s}: {s}", .{ o[1], o[2], r.trim(r.fallback(o[4], o[3])) }));
        const tracks = try r.query(sql("tracks"), &.{x.owner});
        if (tracks.len > 0) try lines.append(r.a, fmt("the uploader's tracks ({d}):", .{tracks.len}));
        for (tracks) |row| try lines.append(r.a, fmt("  {s} — credited to {s}", .{ r.fallback(row[0], "-"), r.fallback(row[1], "-") }));
        const waiting = try r.query(sql("siblings"), &.{ x.owner, x.prefix, uri });
        if (waiting.len > 0) try lines.append(r.a, "the uploader's other items also waiting for review:");
        for (waiting) |row| try lines.append(r.a, fmt("  {s}: {s}", .{ row[0], r.fallback(row[1], "-") }));
        var artists: std.ArrayList(S) = .empty;
        for (x.heard.items) |h| try artists.append(r.a, fmt("%{s} - %", .{r.replace(r.replace(h.artist, "%", ""), "_", "")}));
        const precedents = try r.query(sql("precedents"), &.{ uri, x.prefix, x.owner, r.json(artists.items) });
        try lines.append(r.a, if (precedents.len == 0) "earlier decisions on items like it: none" else "earlier decisions on items like it:");
        for (precedents) |row| try lines.append(r.a, fmt("  \"{s}\" by {s}: found {s}; {s} decided {s}{s}", .{
            row[0],
            r.fallback(row[1], "-"),
            r.fallback(row[2], "-"),
            row[4],
            row[3],
            if (row[5].len > 0) fmt(" (\"{s}\")", .{row[5]}) else "",
        }));
        return r.join("\n", lines.items);
    }
    fn triage(x: *const Review, config: r.J) !Verdict {
        const prompt = try r.parse(@embedFile("triage_prompt.json"));
        const answer = try @import("http.zig").claude(str(config, "model"), .{ .string = r.replace(prompt.string, "{item}", try x.describe()) }, false);
        const decision = try r.required(answer, "decision");
        const note = @import("bsky.zig").clip(try r.required(answer, "reason"), 400);
        const action = str(try r.parse(@embedFile("triage_outcomes.json")), decision);
        if (action.len == 0) return .{ .rule = "triage", .note = fmt("claude: {s}", .{note}) };
        if (x.closable and eq(str(config, "mode"), "on") and r.yes(answer, "sure") and eq(decision, "nothing_wrong")) return .{
            .rule = "triage",
            .action = action,
            .note = fmt("claude: {s}", .{note}),
        };
        return .{
            .rule = "triage",
            .action = action,
            .mode = "dry_run",
            .note = fmt("claude thinks {s}: {s}", .{ str(try r.parse(@embedFile("triage_words.json")), decision), note }),
        };
    }
    fn judge(x: *const Review, config: r.J, lookup: *aliases.Lookup, reads: *i64) !?Verdict {
        const p = x.pending;
        const why_note = try x.why();
        if (x.reopened) return .{ .note = why_note };
        for (try r.array(config, "rule")) |rule| {
            const mode = str(rule, "mode");
            if (eq(mode, "off")) continue;
            const name = str(rule, "name");
            const action: S = if (eq(str(rule, "do"), "nothing wrong")) "acknowledged" else if (eq(str(rule, "do"), "allow")) "override_allow" else if (eq(str(rule, "do"), "keep off feeds")) "override_exclude" else return error.UnknownAction;
            var note = str(rule, "note");
            if (eq(name, "known_alias")) {
                if (!x.scan or x.others.items.len == 0) continue;
                if (p[3].len > 0 and !(eq(p[3], name) and !eq(p[4], "hand_off") and !eq(p[5], mode))) {
                    if (eq(p[3], name)) return null;
                    continue;
                }
                var names: std.ArrayList(S) = .empty;
                for (x.others.items) |h| {
                    for (names.items) |n| {
                        if (std.ascii.eqlIgnoreCase(h.artist, n)) break;
                    } else try names.append(r.a, h.artist);
                }
                if (names.items.len > 3) continue;
                var found: std.ArrayList(S) = .empty;
                var sure = true;
                for (names.items) |n| {
                    const link = lookup.lookup(n, x.owner, x.info[2..5]) catch |err| {
                        std.debug.print("alias lookup deferred: {s}\n", .{@errorName(err)});
                        return null;
                    } orelse {
                        sure = false;
                        continue;
                    };
                    sure = sure and link.sure;
                    try found.append(r.a, link.evidence);
                }
                if (found.items.len == 0) continue;
                if (!sure) return .{ .rule = name, .note = fmt("{s}. {s}", .{ why_note, r.join("; ", found.items) }) };
                note = fmt("{s}: {s}", .{ note, r.join("; ", found.items) });
            } else if (!try x.fits(name)) continue;
            return .{ .rule = name, .mode = mode, .action = action, .note = note };
        }
        if (eq(p[3], "triage")) return null;
        const cfg = r.get(config, "triage");
        if (!r.dry and !eq(str(cfg, "mode"), "off") and r.env("ANTHROPIC_API_KEY", "").len > 0 and reads.* < r.get(cfg, "per_run").integer) {
            reads.* += 1;
            return x.triage(cfg) catch |err| {
                if (err == error.Database or err == error.ConnectionLost or err == error.Timeout or err == error.Stopping) return err;
                return .{ .rule = "triage", .note = fmt("claude couldn't read it: {s}", .{why_note}) };
            };
        }
        return .{ .note = why_note };
    }
};

fn clock(t: i64) S {
    return if (t < 3600) e.clock(t) else fmt("{d}:{d:0>2}:{d:0>2}", .{
        @divTrunc(t, 3600),
        @as(u64, @intCast(@mod(@divTrunc(t, 60), 60))),
        @as(u64, @intCast(@mod(t, 60))),
    });
}

fn settle(p: r.Row, v: Verdict) !void {
    const note = r.cut(v.note, 500);
    if (eq(p[3], v.rule) and eq(p[4], v.action) and eq(p[5], v.mode) and eq(p[6], note)) return;
    if (r.dry) {
        std.debug.print("{s} {s} {s} {s}\n", .{ p[0], v.rule, v.action, v.mode });
        return;
    }
    try r.begin();
    errdefer r.rollback();
    try r.exec("select pg_advisory_xact_lock(hashtext('moderation-subject:' || $1))", &.{p[0]});
    const latest = try r.one("select max(id) from plyr_moderation.events where subject_uri=$1 and (action=any($2) or action=any($3))", &.{ p[0], opening, closing });
    if (eq(latest, p[2])) {
        const id = if (eq(v.mode, "on") and !eq(v.action, "hand_off")) try r.one("select plyr_moderation.record_entry($1,$2,$3,$4,null,null)", &.{ p[0], v.action, fmt("rule:{s}", .{v.rule}), note }) else null;
        try r.exec(sql("settle"), &.{ p[0], p[2], v.rule, v.action, v.mode, note, id });
    }
    try r.commit();
}

pub fn run() !void {
    const config = try r.parse(@embedFile("rules.json"));
    var lookup = aliases.Lookup{ .allocator = r.a };
    var reads: i64 = 0;
    for (try r.query(sql("waiting"), &.{"1000"})) |p| {
        try r.check();
        var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
        defer arena.deinit();
        const prev = r.a;
        r.a = arena.allocator();
        defer r.a = prev;
        const x = try Review.load(p);
        if (try x.judge(config, &lookup, &reads)) |v| try settle(p, v);
    }
}
