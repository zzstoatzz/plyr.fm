//! The review queue, derived from the moderation log: what is waiting (opened
//! and not closed since) or done (closed and not reopened since), each with
//! what it is, who made it and why it is here, so a moderator can tell from
//! the list alone what needs looking at first.

const std = @import("std");
const pg = @import("pg");
const log = @import("log.zig");
const public_media = @import("../delivery/public_media.zig");

pub const Error = error{ Unavailable, OutOfMemory, Corrupt };

pub const State = enum {
    waiting,
    done,
    pub fn parse(text: []const u8) ?State {
        return std.meta.stringToEnum(State, text);
    }
};

/// `reports`: someone reported it (it may also have been flagged).
/// `automatic`: only a scan or a rule put it here.
pub const Source = enum {
    all,
    reports,
    automatic,
    pub fn parse(text: []const u8) ?Source {
        return std.meta.stringToEnum(Source, text);
    }
};

pub const Order = enum {
    oldest,
    newest,
    pub fn parse(text: []const u8) ?Order {
        return std.meta.stringToEnum(Order, text);
    }
};

pub const Options = struct {
    limit: u16,
    /// a previous page's last `cursor`; 0 starts at the beginning
    after: i64 = 0,
    state: State = .waiting,
    source: Source = .all,
    /// done is always newest first
    order: Order = .oldest,
    /// just this subject, for a link straight to one review
    subject: ?[]const u8 = null,
    /// everything about one account: its own subject and what it made
    owner: ?[]const u8 = null,
};

pub const Person = struct {
    did: []const u8,
    handle: ?[]const u8,
    /// for a track's maker, the artist name the track itself gives
    displayName: ?[]const u8,
};

/// The entry that best says why a subject is here: its newest report (a
/// person asked), else its newest flag.
pub const Why = struct {
    action: []const u8,
    actor: []const u8,
    reasonType: ?[]const u8,
    reason: ?[]const u8,
    /// the reporter, when `action` is `reported`
    reporter: ?Person,
    createdAt: i64,
};

/// What the rules runner made of the item's newest review: what a rule did,
/// would do in a dry run, or why it was handed to a person.
pub const Verdict = struct {
    rule: []const u8,
    verdict: []const u8,
    mode: []const u8,
    note: []const u8,
    createdAt: i64,
};

pub const QueueItem = struct {
    /// pass back as `after` for the next page
    cursor: i64,
    subject: []const u8,
    /// the first opening entry since the subject was last closed
    openedAt: i64,
    /// opening entries since then (reports and flags)
    openCount: i64,
    reasonTypes: []const []const u8,
    /// a track's title, an album or playlist's name, an account's display name
    trackTitle: ?[]const u8,
    trackOwner: ?[]const u8,
    decision: ?[]const u8,
    /// `album` or `playlist` when the subject is a list
    listType: ?[]const u8 = null,
    owner: ?Person = null,
    /// a track's cover, an account's avatar
    imageUrl: ?[]const u8 = null,
    why: ?Why = null,
    /// someone reported it, as opposed to only a scan or rule
    reported: bool = false,
    /// done only: the entry that closed it
    closedAction: ?[]const u8 = null,
    closedAt: ?i64 = null,
    /// who closed it: an operator's DID or `rule:<name>`, and the agent key's name
    closedBy: ?[]const u8 = null,
    closedVia: ?[]const u8 = null,
    rule: ?Verdict = null,
};

pub const Counts = struct { waiting: i64, reports: i64, automatic: i64 };

pub fn list(pool: *pg.Pool, allocator: std.mem.Allocator, options: Options) Error![]QueueItem {
    const conn = pool.acquire() catch return error.Unavailable;
    defer pool.release(conn);
    const sql = if (options.state == .done) done_query else waiting_query;
    var result = conn.query(sql, .{
        @as(i64, options.limit),
        options.after,
        @tagName(options.source),
        options.order == .newest,
        options.subject orelse "",
        options.owner orelse "",
    }) catch |err| {
        logQueryError(conn, err);
        return error.Unavailable;
    };
    defer result.deinit();
    var items: std.ArrayList(QueueItem) = .empty;
    while (result.next() catch return error.Unavailable) |row| {
        items.append(allocator, try readItem(allocator, row)) catch return error.OutOfMemory;
    }
    return items.toOwnedSlice(allocator) catch return error.OutOfMemory;
}

pub fn counts(pool: *pg.Pool) Error!Counts {
    const conn = pool.acquire() catch return error.Unavailable;
    defer pool.release(conn);
    var row = (conn.row(counts_query, .{}) catch |err| {
        logQueryError(conn, err);
        return error.Unavailable;
    }) orelse return error.Corrupt;
    defer row.deinit() catch {};
    return .{
        .waiting = row.get(i64, 0) catch return error.Corrupt,
        .reports = row.get(i64, 1) catch return error.Corrupt,
        .automatic = row.get(i64, 2) catch return error.Corrupt,
    };
}

fn readItem(allocator: std.mem.Allocator, row: anytype) Error!QueueItem {
    const reasons = row.get([]const u8, 3) catch return error.Corrupt;
    const owner_did = row.get(?[]const u8, 5) catch return error.Corrupt;
    const why_action = row.get(?[]const u8, 12) catch return error.Corrupt;
    const why_actor = row.get(?[]const u8, 13) catch return error.Corrupt;
    const image = try dupe(allocator, row.get(?[]const u8, 9) catch return error.Corrupt);
    return .{
        .cursor = row.get(i64, 7) catch return error.Corrupt,
        .subject = (try dupe(allocator, row.get([]const u8, 0) catch return error.Corrupt)).?,
        .openedAt = row.get(i64, 1) catch return error.Corrupt,
        .openCount = row.get(i64, 2) catch return error.Corrupt,
        .reasonTypes = try splitReasons(allocator, reasons),
        .trackTitle = try dupe(allocator, row.get(?[]const u8, 4) catch return error.Corrupt),
        .trackOwner = try dupe(allocator, owner_did),
        .decision = try dupe(allocator, row.get(?[]const u8, 6) catch return error.Corrupt),
        .listType = try dupe(allocator, row.get(?[]const u8, 8) catch return error.Corrupt),
        .imageUrl = public_media.canonicalImageOwned(allocator, image) catch return error.OutOfMemory,
        .owner = if (owner_did) |did| .{
            .did = (try dupe(allocator, did)).?,
            .handle = try dupe(allocator, row.get(?[]const u8, 10) catch return error.Corrupt),
            .displayName = try dupe(allocator, row.get(?[]const u8, 11) catch return error.Corrupt),
        } else null,
        .why = if (why_action) |action| .{
            .action = (try dupe(allocator, action)).?,
            .actor = (try dupe(allocator, why_actor orelse "")).?,
            .reasonType = try dupe(allocator, row.get(?[]const u8, 14) catch return error.Corrupt),
            .reason = try dupe(allocator, row.get(?[]const u8, 15) catch return error.Corrupt),
            .reporter = if (std.mem.eql(u8, action, "reported") and why_actor != null) .{
                .did = (try dupe(allocator, why_actor)).?,
                .handle = try dupe(allocator, row.get(?[]const u8, 16) catch return error.Corrupt),
                .displayName = try dupe(allocator, row.get(?[]const u8, 17) catch return error.Corrupt),
            } else null,
            .createdAt = row.get(i64, 18) catch return error.Corrupt,
        } else null,
        .reported = row.get(bool, 19) catch return error.Corrupt,
        .closedAction = try dupe(allocator, row.get(?[]const u8, 20) catch return error.Corrupt),
        .closedAt = row.get(?i64, 21) catch return error.Corrupt,
        .closedBy = try dupe(allocator, row.get(?[]const u8, 22) catch return error.Corrupt),
        .closedVia = try dupe(allocator, row.get(?[]const u8, 23) catch return error.Corrupt),
        .rule = if (row.get(?[]const u8, 24) catch return error.Corrupt) |rule| .{
            .rule = (try dupe(allocator, rule)).?,
            .verdict = (try dupe(allocator, row.get([]const u8, 25) catch return error.Corrupt)).?,
            .mode = (try dupe(allocator, row.get([]const u8, 26) catch return error.Corrupt)).?,
            .note = (try dupe(allocator, row.get([]const u8, 27) catch return error.Corrupt)).?,
            .createdAt = row.get(i64, 28) catch return error.Corrupt,
        } else null,
    };
}

fn dupe(allocator: std.mem.Allocator, value: ?[]const u8) Error!?[]const u8 {
    return if (value) |text| allocator.dupe(u8, text) catch return error.OutOfMemory else null;
}

fn splitReasons(allocator: std.mem.Allocator, joined: []const u8) Error![]const []const u8 {
    var out: std.ArrayList([]const u8) = .empty;
    var it = std.mem.tokenizeScalar(u8, joined, ',');
    while (it.next()) |part| out.append(allocator, allocator.dupe(u8, part) catch return error.OutOfMemory) catch return error.OutOfMemory;
    return out.toOwnedSlice(allocator) catch return error.OutOfMemory;
}

fn logQueryError(conn: *pg.Conn, err: anyerror) void {
    if (conn.err) |pg_err|
        std.log.err("moderation queue query failed: {}: {s}", .{ err, pg_err.message })
    else
        std.log.err("moderation queue query failed: {}", .{err});
}

// Both queries return the same columns: subject, opened_at_ms, open_count,
// reasons, title, owner_did, decision, cursor, list_type, image_url,
// owner_handle, owner_name, why_action, why_actor, why_reason_type,
// why_reason, reporter_handle, reporter_name, why_at_ms, reported,
// closed_action, closed_at_ms, closed_by, closed_via, then the newest
// review's rule verdict (rule, verdict, mode, note, at_ms). $1 limit,
// $2 cursor, $3 source, $4 newest first, $5 one subject ('' for all),
// $6 one owner ('' for all). The why is the review's newest report, else its
// newest flag; a review a person reopened keeps what opened it before.
const describe =
    \\SELECT s.subject_uri, s.opened_at_ms, s.open_count, s.reasons,
    \\       coalesce(t.title, l.name, si.display_name), coalesce(t.owner_did, l.owner_did),
    \\       coalesce(p.moderation_decision, lp.moderation_decision), s.cursor, l.list_type,
    \\       coalesce(t.image_url, si.avatar_url), oi.handle, coalesce(t.artist_name, oi.display_name),
    \\       w.action, w.actor, w.reason_type, w.reason, ri.handle, ri.display_name,
    \\       (extract(epoch FROM w.created_at) * 1000)::bigint, w.action = 'reported',
    \\       s.closed_action, s.closed_at_ms, s.closed_by, s.closed_via,
    \\       v.rule, v.verdict, v.mode, v.note, (extract(epoch FROM v.created_at) * 1000)::bigint
    \\FROM subjects s
    \\JOIN plyr_moderation.events w ON w.id = coalesce(s.report_id, s.last_open_id,
    \\  (SELECT max(o.id) FROM plyr_moderation.events o WHERE o.subject_uri = s.subject_uri AND o.action IN
++ log.SQL_ORIGIN ++
    \\  ), s.first_open_id)
    \\LEFT JOIN LATERAL (
    \\  SELECT rule, verdict, mode, note, created_at FROM plyr_moderation.rule_verdicts r
    \\  WHERE r.subject_uri = s.subject_uri AND r.opening_id >= s.first_open_id
    \\  ORDER BY r.opening_id DESC LIMIT 1
    \\) v ON true
    \\LEFT JOIN plyr_index.track_records t ON t.record_uri = s.subject_uri AND NOT t.deleted
    \\LEFT JOIN plyr_index.list_records l ON l.record_uri = s.subject_uri AND NOT l.deleted
    \\LEFT JOIN plyr_index.actor_identities si ON si.did = s.subject_uri
    \\LEFT JOIN plyr_index.actor_identities oi ON oi.did = coalesce(t.owner_did, l.owner_did)
    \\LEFT JOIN plyr_index.actor_identities ri ON ri.did = w.actor AND w.action = 'reported'
    \\LEFT JOIN plyr_index.track_policies p ON p.record_uri = s.subject_uri
    \\LEFT JOIN plyr_index.list_policies lp ON lp.record_uri = s.subject_uri
    \\WHERE ($3 = 'all' OR ($3 = 'reports') = (w.action = 'reported'))
    \\  AND ($5 = '' OR s.subject_uri = $5)
    \\  AND ($6 = '' OR $6 = CASE WHEN s.subject_uri LIKE 'did:%' THEN s.subject_uri ELSE split_part(s.subject_uri, '/', 3) END)
;

const waiting_query =
    \\WITH closed AS (
    \\  SELECT subject_uri, max(id) AS id FROM plyr_moderation.events
    \\  WHERE action IN
++ log.SQL_CLOSING ++
    \\ GROUP BY subject_uri
    \\), subjects AS (
    \\  SELECT e.subject_uri,
    \\         min(e.id) AS cursor,
    \\         (extract(epoch FROM min(e.created_at)) * 1000)::bigint AS opened_at_ms,
    \\         count(*) AS open_count,
    \\         coalesce(string_agg(DISTINCT e.reason_type, ','), '') AS reasons,
    \\         max(e.id) FILTER (WHERE e.action = 'reported') AS report_id,
    \\         max(e.id) FILTER (WHERE e.action <> 'reopened') AS last_open_id,
    \\         min(e.id) AS first_open_id,
    \\         NULL::text AS closed_action, NULL::bigint AS closed_at_ms,
    \\         NULL::text AS closed_by, NULL::text AS closed_via
    \\  FROM plyr_moderation.events e
    \\  LEFT JOIN closed c ON c.subject_uri = e.subject_uri
    \\  WHERE e.action IN
++ log.SQL_OPENING ++
    \\ AND e.id > coalesce(c.id, 0)
    \\  GROUP BY e.subject_uri
    \\)
++ describe ++
    \\  AND CASE WHEN $4 THEN ($2::bigint = 0 OR s.cursor < $2::bigint) ELSE s.cursor > $2::bigint END
    \\ORDER BY CASE WHEN $4 THEN -s.cursor ELSE s.cursor END
    \\LIMIT $1::bigint
;

// closed by its newest closing entry and not reopened since; the why is what
// opened it before that close
const done_query =
    \\WITH closes AS (
    \\  SELECT DISTINCT ON (subject_uri) subject_uri, id, action, actor, via, created_at
    \\  FROM plyr_moderation.events WHERE action IN
++ log.SQL_CLOSING ++
    \\  ORDER BY subject_uri, id DESC
    \\), subjects AS (
    \\  SELECT c.subject_uri, c.id AS cursor,
    \\         (extract(epoch FROM min(o.created_at)) * 1000)::bigint AS opened_at_ms,
    \\         count(o.id) AS open_count,
    \\         coalesce(string_agg(DISTINCT o.reason_type, ','), '') AS reasons,
    \\         max(o.id) FILTER (WHERE o.action = 'reported') AS report_id,
    \\         max(o.id) FILTER (WHERE o.action <> 'reopened') AS last_open_id,
    \\         min(o.id) AS first_open_id,
    \\         c.action AS closed_action, (extract(epoch FROM c.created_at) * 1000)::bigint AS closed_at_ms,
    \\         c.actor AS closed_by, c.via AS closed_via
    \\  FROM closes c
    \\  JOIN plyr_moderation.events o ON o.subject_uri = c.subject_uri AND o.id < c.id AND o.action IN
++ log.SQL_OPENING ++
    \\  -- only what opened this review, not reviews closed before it
    \\   AND o.id > coalesce((SELECT max(p.id) FROM plyr_moderation.events p
    \\     WHERE p.subject_uri = c.subject_uri AND p.id < c.id AND p.action IN
++ log.SQL_CLOSING ++
    \\   ), 0)
    \\  WHERE NOT EXISTS (
    \\    SELECT 1 FROM plyr_moderation.events r
    \\    WHERE r.subject_uri = c.subject_uri AND r.id > c.id AND r.action IN
++ log.SQL_OPENING ++
    \\  )
    \\  GROUP BY c.subject_uri, c.id, c.action, c.actor, c.via, c.created_at
    \\)
++ describe ++
    \\  AND ($2::bigint = 0 OR s.cursor < $2::bigint) AND ($4 OR true)
    \\ORDER BY s.cursor DESC
    \\LIMIT $1::bigint
;

const counts_query =
    \\WITH closed AS (
    \\  SELECT subject_uri, max(id) AS id FROM plyr_moderation.events
    \\  WHERE action IN
++ log.SQL_CLOSING ++
    \\ GROUP BY subject_uri
    \\), open AS (
    \\  SELECT e.subject_uri, bool_or(e.action = 'reported') AS reported
    \\  FROM plyr_moderation.events e
    \\  LEFT JOIN closed c ON c.subject_uri = e.subject_uri
    \\  WHERE e.action IN
++ log.SQL_OPENING ++
    \\ AND e.id > coalesce(c.id, 0)
    \\  GROUP BY e.subject_uri
    \\)
    \\SELECT count(*), count(*) FILTER (WHERE reported), count(*) FILTER (WHERE NOT reported) FROM open
;
