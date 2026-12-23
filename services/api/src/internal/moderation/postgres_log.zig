//! The moderation log in PostgreSQL (`plyr_moderation.events`, migration
//! 0048), plus the one projection it owns: an operator's allow/exclude
//! decision on `plyr_index.track_policies`, which feeds, search, radio and
//! stats already read. Labels it signs live in postgres_labels.zig.

const std = @import("std");
const pg = @import("pg");
const log = @import("log.zig");
const Labeler = @import("labeler.zig").Labeler;
const labels = @import("postgres_labels.zig");
const quota = @import("../quota/postgres_quota.zig");
const queue_store = @import("postgres_queue.zig");

pub const StoredLabel = labels.StoredLabel;
pub const LabelQuery = labels.LabelQuery;

const Action = log.Action;

pub const Error = error{ Unavailable, OutOfMemory, Corrupt, LabelerUnavailable, LabelNotAllowed };

pub const Entry = struct {
    subject: []const u8,
    action: Action,
    actor: []const u8,
    reason_type: ?log.ReasonType = null,
    reason: ?[]const u8 = null,
    /// the label value, for label_applied / label_negated
    label_value: ?[]const u8 = null,
    /// the agent key an operator acted through, by its name
    via: ?[]const u8 = null,
};

pub const Recorded = struct {
    id: i64,
    subject: []const u8,
    action: []const u8,
    actor: []const u8,
    reasonType: ?[]const u8,
    reason: ?[]const u8,
    labelValue: ?[]const u8,
    via: ?[]const u8 = null,
    createdAt: i64,
};

pub const QueueItem = queue_store.QueueItem;
pub const QueueOptions = queue_store.Options;
pub const QueueCounts = queue_store.Counts;

/// `unknown`: the subject is not an icon pack, or a track, comment or account plyr has seen.
/// `limited`: the reporter is out of their `reports` quota for the hour.
pub const ReportOutcome = enum { recorded, duplicate, unknown, limited };

pub const PostgresModerationLog = struct {
    pool: *pg.Pool,
    track_collection: []const u8,
    /// null: label actions are refused
    labeler: ?*const Labeler = null,

    /// One report per reporter per subject per day; later ones are accepted
    /// and dropped, so a reporter cannot tell they were deduplicated.
    pub fn report(self: *PostgresModerationLog, entry: Entry) Error!ReportOutcome {
        std.debug.assert(entry.action == .reported);
        const conn = self.pool.acquire() catch return error.Unavailable;
        defer self.pool.release(conn);
        try begin(conn);
        var committed = false;
        defer if (!committed) rollback(conn);
        // one reporter at a time, so a double submit cannot slip past the checks
        try exec(conn, "SELECT pg_advisory_xact_lock(hashtext('moderation-report:' || $1))", .{entry.actor});
        const outcome: ?ReportOutcome = if (!try exists(conn, subject_known_query, .{entry.subject}))
            .unknown
        else if (try exists(conn, recent_report_query, .{ entry.actor, entry.subject }))
            .duplicate
        else if (!try reportGranted(conn, entry.actor))
            .limited
        else
            null;
        if (outcome) |value| return value;
        _ = try insert(conn, entry);
        try commit(conn);
        committed = true;
        return .recorded;
    }

    /// Append one entry and, for a decision on a track, project it in the
    /// same transaction so the log and what listeners see cannot disagree.
    pub fn record(self: *PostgresModerationLog, entry: Entry, now_ms: i64) Error!i64 {
        var signed: ?@import("zat").Label = null;
        var arena_state = std.heap.ArenaAllocator.init(std.heap.page_allocator);
        defer arena_state.deinit();
        if (entry.action.isLabel()) {
            const value = entry.label_value orelse return error.LabelNotAllowed;
            if (!log.labelAllowed(entry.subject, value, self.track_collection)) return error.LabelNotAllowed;
            const labeler = self.labeler orelse return error.LabelerUnavailable;
            signed = labeler.sign(arena_state.allocator(), entry.subject, value, entry.action == .label_negated, now_ms) catch |err| switch (err) {
                error.OutOfMemory => return error.OutOfMemory,
                else => return error.LabelerUnavailable,
            };
        } else if (entry.label_value != null) return error.LabelNotAllowed;

        const conn = self.pool.acquire() catch return error.Unavailable;
        defer self.pool.release(conn);
        try begin(conn);
        var committed = false;
        defer if (!committed) rollback(conn);
        // the entry and its projection, in log order per subject; the rules
        // runner records through the same function (migration 0075)
        const id = try recordEntry(conn, entry);
        if (signed) |label| {
            try labels.insert(conn, label, id);
            try labels.project(conn, entry.subject, label.val, !label.neg, now_ms * 1000);
        }
        try commit(conn);
        committed = true;
        return id;
    }

    pub fn queue(self: *PostgresModerationLog, allocator: std.mem.Allocator, options: QueueOptions) Error![]QueueItem {
        return queue_store.list(self.pool, allocator, options);
    }

    pub fn queueCounts(self: *PostgresModerationLog) Error!QueueCounts {
        return queue_store.counts(self.pool);
    }

    pub fn queryLabels(self: *PostgresModerationLog, allocator: std.mem.Allocator, request: LabelQuery) Error![]StoredLabel {
        return labels.query(self.pool, allocator, request);
    }

    pub fn history(self: *PostgresModerationLog, allocator: std.mem.Allocator, subject: []const u8) Error![]Recorded {
        const conn = self.pool.acquire() catch return error.Unavailable;
        defer self.pool.release(conn);
        var result = conn.query(history_query, .{subject}) catch |err| {
            logQueryError(conn, err);
            return error.Unavailable;
        };
        defer result.deinit();
        var entries: std.ArrayList(Recorded) = .empty;
        while (result.next() catch return error.Unavailable) |row| {
            entries.append(allocator, .{
                .id = row.get(i64, 0) catch return error.Corrupt,
                .subject = try allocator.dupe(u8, row.get([]const u8, 1) catch return error.Corrupt),
                .action = try allocator.dupe(u8, row.get([]const u8, 2) catch return error.Corrupt),
                .actor = try allocator.dupe(u8, row.get([]const u8, 3) catch return error.Corrupt),
                .reasonType = try dupeOptional(allocator, row.get(?[]const u8, 4) catch return error.Corrupt),
                .reason = try dupeOptional(allocator, row.get(?[]const u8, 5) catch return error.Corrupt),
                .labelValue = try dupeOptional(allocator, row.get(?[]const u8, 6) catch return error.Corrupt),
                .createdAt = row.get(i64, 7) catch return error.Corrupt,
                .via = try dupeOptional(allocator, row.get(?[]const u8, 8) catch return error.Corrupt),
            }) catch return error.OutOfMemory;
        }
        return entries.toOwnedSlice(allocator) catch return error.OutOfMemory;
    }
};

fn insert(conn: *pg.Conn, entry: Entry) Error!i64 {
    const reason_type: ?[]const u8 = if (entry.reason_type) |value| @tagName(value) else null;
    var row = (conn.row(insert_query, .{ entry.subject, @tagName(entry.action), entry.actor, reason_type, entry.reason, entry.label_value }) catch |err| {
        logQueryError(conn, err);
        return error.Unavailable;
    }) orelse return error.Corrupt;
    defer row.deinit() catch {};
    return row.get(i64, 0) catch return error.Corrupt;
}

fn recordEntry(conn: *pg.Conn, entry: Entry) Error!i64 {
    var row = (conn.row(record_entry_query, .{ entry.subject, @tagName(entry.action), entry.actor, entry.reason, entry.label_value, entry.via }) catch |err| {
        logQueryError(conn, err);
        return error.Unavailable;
    }) orelse return error.Corrupt;
    defer row.deinit() catch {};
    return row.get(i64, 0) catch return error.Corrupt;
}

fn exec(conn: *pg.Conn, sql: []const u8, args: anytype) Error!void {
    _ = conn.exec(sql, args) catch |err| {
        logQueryError(conn, err);
        return error.Unavailable;
    };
}

fn exists(conn: *pg.Conn, sql: []const u8, args: anytype) Error!bool {
    var row = conn.row(sql, args) catch |err| {
        logQueryError(conn, err);
        return error.Unavailable;
    };
    if (row) |*value| {
        value.deinit() catch {};
        return true;
    }
    return false;
}

fn begin(conn: *pg.Conn) Error!void {
    // the api's role defaults to read-only transactions
    _ = conn.exec("BEGIN READ WRITE", .{}) catch |err| {
        logQueryError(conn, err);
        return error.Unavailable;
    };
}

fn commit(conn: *pg.Conn) Error!void {
    _ = conn.exec("COMMIT", .{}) catch |err| {
        logQueryError(conn, err);
        return error.Unavailable;
    };
}

fn rollback(conn: *pg.Conn) void {
    _ = conn.exec("ROLLBACK", .{}) catch {};
}

fn dupeOptional(allocator: std.mem.Allocator, value: ?[]const u8) Error!?[]const u8 {
    return if (value) |text| allocator.dupe(u8, text) catch return error.OutOfMemory else null;
}

fn logQueryError(conn: *pg.Conn, err: anyerror) void {
    if (conn.err) |pg_err|
        std.log.err("moderation query failed: {}: {s}", .{ err, pg_err.message })
    else
        std.log.err("moderation query failed: {}", .{err});
}

const insert_query =
    \\INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason_type, reason, label_value)
    \\VALUES ($1, $2, $3, $4, $5, $6) RETURNING id
;

/// Icon packs live in doodl's collection, which plyr does not index, so any
/// well-formed one can be reported; the reports quota still applies.
const subject_known_query =
    \\SELECT 1 WHERE EXISTS (SELECT 1 FROM plyr_index.track_records WHERE record_uri = $1 AND NOT deleted)
    \\  OR EXISTS (SELECT 1 FROM plyr_index.comment_records WHERE record_uri = $1 AND NOT deleted)
    \\  OR EXISTS (SELECT 1 FROM plyr_index.actor_identities WHERE did = $1)
    \\  OR EXISTS (SELECT 1 FROM plyr_index.track_records WHERE owner_did = $1 AND NOT deleted)
    \\  OR $1 ~ '^at://did:[a-z]+:[A-Za-z0-9._:%-]+/tech\.waow\.doodl\.iconpack/[A-Za-z0-9]{13}$'
;

/// A report spends one of the reporter's `reports` quota (30 an hour, see
/// migration 0064) in the report's transaction, so a dropped report costs nothing.
fn reportGranted(conn: *pg.Conn, reporter: []const u8) Error!bool {
    var buffer: [64]u8 = undefined;
    var fixed = std.heap.FixedBufferAllocator.init(&buffer);
    const grant = quota.spend(fixed.allocator(), conn, .reports, reporter, 1) catch |err| switch (err) {
        error.Unavailable => return error.Unavailable,
        error.Corrupt => return error.Corrupt,
    };
    return grant.granted;
}

const recent_report_query =
    \\SELECT 1 FROM plyr_moderation.events
    \\WHERE action = 'reported' AND actor = $1 AND subject_uri = $2
    \\  AND created_at > clock_timestamp() - interval '1 day'
    \\LIMIT 1
;

const record_entry_query = "SELECT plyr_moderation.record_entry($1, $2, $3, $4, $5, $6)";

const history_query =
    \\SELECT id, subject_uri, action, actor, reason_type, reason, label_value,
    \\       (extract(epoch FROM created_at) * 1000)::bigint, via
    \\FROM plyr_moderation.events WHERE subject_uri = $1 ORDER BY id
;

test "the log derives the queue and projects decisions onto track policies" {
    const url = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const lock = @import("../testing/postgres_lock.zig");
    lock.lock(io);
    defer lock.unlock(io);
    var database = try @import("../index/postgres_track_store.zig").PostgresTrackStore.init(allocator, io, std.mem.span(url), 2);
    defer database.deinit();
    const pool = database.pool;
    var name = (try pool.row("SELECT current_database()", .{})).?;
    const safe = std.mem.eql(u8, try name.get([]const u8, 0), "zig_test");
    try name.deinit();
    if (!safe) return error.UnsafeTestDatabase;

    try resetTestSchema(pool);

    const cover = "at://did:plc:artist/fm.plyr.track/cover";
    const labeled = "at://did:plc:artist/fm.plyr.track/labeled";
    const private = "at://did:plc:artist/fm.plyr.track/private";
    _ = try pool.exec("INSERT INTO plyr_index.track_records VALUES ($1,'did:plc:artist','a cover',false),($2,'did:plc:artist','labeled',false)", .{ cover, labeled });
    _ = try pool.exec("INSERT INTO plyr_index.track_policies (record_uri, operator_labels, moderation_write_source, moderation_observed_at_us) VALUES ($1,'[\"copyright-violation\"]','labeler_sync',1)", .{labeled});
    _ = try pool.exec("INSERT INTO plyr_index.track_policies (record_uri, visibility) VALUES ($1,'private')", .{private});

    var moderation: PostgresModerationLog = .{ .pool = pool, .track_collection = "fm.plyr.track" };
    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();

    // two reporters, one of them twice: the duplicate is dropped
    try std.testing.expectEqual(ReportOutcome.recorded, try moderation.report(.{ .subject = cover, .action = .reported, .actor = "did:plc:one", .reason_type = .copyright, .reason = "this is someone else's song" }));
    try std.testing.expectEqual(ReportOutcome.duplicate, try moderation.report(.{ .subject = cover, .action = .reported, .actor = "did:plc:one", .reason_type = .copyright }));
    try std.testing.expectEqual(ReportOutcome.recorded, try moderation.report(.{ .subject = cover, .action = .reported, .actor = "did:plc:two", .reason_type = .spam }));
    // reports must name something plyr has seen, and a reporter is rate limited
    try std.testing.expectEqual(ReportOutcome.unknown, try moderation.report(.{ .subject = "at://did:plc:x/fm.plyr.track/nope", .action = .reported, .actor = "did:plc:one", .reason_type = .spam }));
    try std.testing.expectEqual(ReportOutcome.recorded, try moderation.report(.{ .subject = "did:plc:artist", .action = .reported, .actor = "did:plc:one", .reason_type = .impersonation }));
    try std.testing.expectEqual(ReportOutcome.recorded, try moderation.report(.{ .subject = "did:plc:listener", .action = .reported, .actor = "did:plc:one", .reason_type = .harassment }));
    _ = try pool.exec("SELECT plyr_quota.spend('reports', 'did:plc:spammy', 30)", .{});
    try std.testing.expectEqual(ReportOutcome.limited, try moderation.report(.{ .subject = cover, .action = .reported, .actor = "did:plc:spammy", .reason_type = .spam }));
    _ = try moderation.record(.{ .subject = "did:plc:artist", .action = .acknowledged, .actor = "did:plc:operator" }, 0);
    _ = try moderation.record(.{ .subject = "did:plc:listener", .action = .acknowledged, .actor = "did:plc:operator" }, 0);

    _ = try moderation.record(.{ .subject = labeled, .action = .flagged_by_scan, .actor = "scan:audd" }, 0);

    var open = try moderation.queue(arena, .{ .limit = 50 });
    try std.testing.expectEqual(@as(usize, 2), open.len);
    try std.testing.expectEqualStrings(cover, open[0].subject);
    try std.testing.expectEqual(@as(i64, 2), open[0].openCount);
    try std.testing.expectEqual(@as(usize, 2), open[0].reasonTypes.len);
    try std.testing.expectEqualStrings("a cover", open[0].trackTitle.?);
    try std.testing.expectEqual(@as(?[]const u8, null), open[0].decision);
    const rest = try moderation.queue(arena, .{ .limit = 50, .after = open[0].cursor });
    try std.testing.expectEqual(@as(usize, 1), rest.len);
    try std.testing.expectEqualStrings(labeled, rest[0].subject);

    // each item says why it's here: the newest report, with its reporter named
    _ = try pool.exec("INSERT INTO plyr_index.actor_identities VALUES ('did:plc:two','two.test','Two'),('did:plc:artist','artist.test','The Artist')", .{});
    open = try moderation.queue(arena, .{ .limit = 50 });
    try std.testing.expectEqualStrings("reported", open[0].why.?.action);
    try std.testing.expectEqualStrings("spam", open[0].why.?.reasonType.?);
    try std.testing.expectEqualStrings("Two", open[0].why.?.reporter.?.displayName.?);
    try std.testing.expectEqualStrings("The Artist", open[0].owner.?.displayName.?);
    // a track names its own artist, which wins over the account's name
    _ = try pool.exec("UPDATE plyr_index.track_records SET artist_name = 'The Band' WHERE record_uri = $1", .{cover});
    try std.testing.expectEqualStrings("The Band", (try moderation.queue(arena, .{ .limit = 1 }))[0].owner.?.displayName.?);
    try std.testing.expect(open[0].reported);
    try std.testing.expectEqualStrings("scan:audd", open[1].why.?.actor);
    try std.testing.expect(open[1].why.?.reporter == null);
    try std.testing.expect(!open[1].reported);
    // filters, order and one subject
    const reports = try moderation.queue(arena, .{ .limit = 50, .source = .reports });
    try std.testing.expectEqual(@as(usize, 1), reports.len);
    try std.testing.expectEqualStrings(cover, reports[0].subject);
    const automatic = try moderation.queue(arena, .{ .limit = 50, .source = .automatic });
    try std.testing.expectEqual(@as(usize, 1), automatic.len);
    try std.testing.expectEqualStrings(labeled, automatic[0].subject);
    const newest = try moderation.queue(arena, .{ .limit = 1, .order = .newest });
    try std.testing.expectEqualStrings(labeled, newest[0].subject);
    const older = try moderation.queue(arena, .{ .limit = 1, .order = .newest, .after = newest[0].cursor });
    try std.testing.expectEqualStrings(cover, older[0].subject);
    const one = try moderation.queue(arena, .{ .limit = 50, .subject = labeled });
    try std.testing.expectEqual(@as(usize, 1), one.len);
    const counts = try moderation.queueCounts();
    try std.testing.expectEqual(@as(i64, 2), counts.waiting);
    try std.testing.expectEqual(@as(i64, 1), counts.reports);
    try std.testing.expectEqual(@as(i64, 1), counts.automatic);
    // done: the two accounts acknowledged earlier, newest close first
    const done = try moderation.queue(arena, .{ .limit = 50, .state = .done });
    try std.testing.expectEqual(@as(usize, 2), done.len);
    try std.testing.expectEqualStrings("did:plc:listener", done[0].subject);
    try std.testing.expectEqualStrings("acknowledged", done[0].closedAction.?);
    try std.testing.expectEqualStrings("harassment", done[0].why.?.reasonType.?);

    // allowing a cover closes it and projects onto a track with no policy row
    _ = try moderation.record(.{ .subject = cover, .action = .override_allow, .actor = "did:plc:operator", .reason = "licensed cover" }, 0);
    const decided = try moderation.queue(arena, .{ .limit = 50, .state = .done });
    try std.testing.expectEqualStrings(cover, decided[0].subject);
    try std.testing.expectEqualStrings("override_allow", decided[0].closedAction.?);
    try std.testing.expectEqualStrings("allow", decided[0].decision.?);
    open = try moderation.queue(arena, .{ .limit = 50 });
    try std.testing.expectEqual(@as(usize, 1), open.len);
    try std.testing.expectEqualStrings(labeled, open[0].subject);
    var policy = (try pool.row("SELECT moderation_decision, moderation_write_source FROM plyr_index.track_policies WHERE record_uri=$1", .{cover})).?;
    try std.testing.expectEqualStrings("allow", try policy.get([]const u8, 0));
    try std.testing.expectEqualStrings("moderation_log", try policy.get([]const u8, 1));
    try policy.deinit();

    // a fresh report reopens it; the decision stays until someone changes it
    try std.testing.expectEqual(ReportOutcome.recorded, try moderation.report(.{ .subject = cover, .action = .reported, .actor = "did:plc:three", .reason_type = .other }));
    open = try moderation.queue(arena, .{ .limit = 50 });
    try std.testing.expectEqual(@as(usize, 2), open.len);
    try std.testing.expectEqual(@as(i64, 1), open[1].openCount);
    try std.testing.expectEqualStrings("allow", open[1].decision.?);

    // clearing removes a decision-only row and keeps rows carrying anything else
    _ = try moderation.record(.{ .subject = cover, .action = .override_clear, .actor = "did:plc:operator" }, 0);
    var gone = try pool.row("SELECT 1 FROM plyr_index.track_policies WHERE record_uri=$1", .{cover});
    try std.testing.expect(gone == null);
    if (gone) |*row| try row.deinit();
    _ = try moderation.record(.{ .subject = labeled, .action = .override_exclude, .actor = "did:plc:operator" }, 0);
    _ = try moderation.record(.{ .subject = labeled, .action = .override_clear, .actor = "did:plc:operator" }, 0);
    var kept = (try pool.row("SELECT operator_labels::text, moderation_decision, moderation_write_source FROM plyr_index.track_policies WHERE record_uri=$1", .{labeled})).?;
    try std.testing.expectEqualStrings("[\"copyright-violation\"]", try kept.get([]const u8, 0));
    try std.testing.expectEqual(@as(?[]const u8, null), try kept.get(?[]const u8, 1));
    try std.testing.expectEqualStrings("moderation_log", try kept.get([]const u8, 2));
    try kept.deinit();
    _ = try moderation.record(.{ .subject = private, .action = .override_exclude, .actor = "did:plc:operator" }, 0);
    _ = try moderation.record(.{ .subject = private, .action = .override_clear, .actor = "did:plc:operator" }, 0);
    var still = (try pool.row("SELECT visibility, moderation_write_source FROM plyr_index.track_policies WHERE record_uri=$1", .{private})).?;
    try std.testing.expectEqualStrings("private", try still.get([]const u8, 0));
    try std.testing.expectEqual(@as(?[]const u8, null), try still.get(?[]const u8, 1));
    try still.deinit();

    // an album flagged for its cover is listed by name; a decision on it
    // projects onto list policies, and clearing drops the row
    const album = "at://did:plc:artist/fm.plyr.list/album";
    _ = try pool.exec("INSERT INTO plyr_index.list_records VALUES ($1,'did:plc:artist','an album',false,'album')", .{album});
    _ = try moderation.record(.{ .subject = album, .action = .flagged_by_scan, .actor = "scan:cover", .reason = "high: sexual: nudity" }, 0);
    open = try moderation.queue(arena, .{ .limit = 50 });
    try std.testing.expectEqualStrings(album, open[open.len - 1].subject);
    try std.testing.expectEqualStrings("an album", open[open.len - 1].trackTitle.?);
    try std.testing.expectEqualStrings("album", open[open.len - 1].listType.?);
    _ = try moderation.record(.{ .subject = album, .action = .override_exclude, .actor = "did:plc:operator" }, 0);
    var excluded = (try pool.row("SELECT moderation_decision FROM plyr_index.list_policies WHERE record_uri=$1", .{album})).?;
    try std.testing.expectEqualStrings("exclude", try excluded.get([]const u8, 0));
    try excluded.deinit();
    _ = try moderation.record(.{ .subject = album, .action = .override_clear, .actor = "did:plc:operator" }, 0);
    var cleared = try pool.row("SELECT 1 FROM plyr_index.list_policies WHERE record_uri=$1", .{album});
    try std.testing.expect(cleared == null);
    if (cleared) |*row| try row.deinit();

    // other subjects are logged without touching any policy
    _ = try moderation.record(.{ .subject = "did:plc:spammer", .action = .override_exclude, .actor = "did:plc:operator" }, 0);
    const entries = try moderation.history(arena, cover);
    try std.testing.expectEqual(@as(usize, 5), entries.len);
    try std.testing.expectEqualStrings("reported", entries[0].action);
    try std.testing.expectEqualStrings("this is someone else's song", entries[0].reason.?);
    try std.testing.expectEqualStrings("override_clear", entries[4].action);

    // icon packs are reportable without being indexed; the drawings in them are not
    try std.testing.expectEqual(ReportOutcome.recorded, try moderation.report(.{ .subject = "at://did:plc:drawer/tech.waow.doodl.iconpack/3n5cxabcdef22", .action = .reported, .actor = "did:plc:pack-reporter", .reason_type = .harassment }));
    try std.testing.expectEqual(ReportOutcome.unknown, try moderation.report(.{ .subject = "at://did:plc:drawer/tech.waow.doodl.drawing/3n5cxabcdef22", .action = .reported, .actor = "did:plc:pack-reporter", .reason_type = .harassment }));
}

/// A minimal plyr_index plus migrations 0048-0049, for this file's and
/// postgres_labels.zig's tests.
pub fn resetTestSchema(pool: *pg.Pool) !void {
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_moderation CASCADE", .{});
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.track_records (record_uri text PRIMARY KEY, owner_did text, title text, deleted boolean NOT NULL DEFAULT false, image_url text, artist_name text)", .{});
    _ = try pool.exec(
        \\CREATE TABLE plyr_index.track_policies (
        \\  record_uri text PRIMARY KEY, visibility text,
        \\  operator_labels jsonb NOT NULL DEFAULT '[]', moderation_decision text,
        \\  moderation_write_source text, moderation_observed_at_us bigint,
        \\  CONSTRAINT ck_track_policies_nonempty CHECK (visibility IS NOT NULL OR jsonb_array_length(operator_labels) > 0 OR moderation_decision IS NOT NULL))
    , .{});
    _ = try pool.exec("CREATE TABLE plyr_index.list_records (record_uri text PRIMARY KEY, owner_did text, name text, deleted boolean NOT NULL DEFAULT false, list_type text)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.list_policies (record_uri text PRIMARY KEY, moderation_decision text NOT NULL, moderation_write_source text NOT NULL, moderation_observed_at_us bigint NOT NULL)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.comment_records (record_uri text PRIMARY KEY, deleted boolean NOT NULL DEFAULT false)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.actor_identities (did text PRIMARY KEY, handle text, display_name text, avatar_url text)", .{});
    _ = try pool.exec("INSERT INTO plyr_index.actor_identities VALUES ('did:plc:listener')", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.account_label_policies (owner_did text PRIMARY KEY, operator_labels jsonb NOT NULL CHECK (operator_labels = '[\"ai\"]'::jsonb), observed_at_us bigint NOT NULL, expires_at_us bigint)", .{});
    _ = try pool.exec(@embedFile("migration_0048"), .{});
    _ = try pool.exec(@embedFile("migration_0049"), .{});
    _ = try pool.exec(@embedFile("migration_0075_moderation_agents"), .{});
    try quota.resetTestSchema(pool);
}

test "a rule's close can be reopened by a person, keeping what opened it" {
    const url = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    const lock = @import("../testing/postgres_lock.zig");
    lock.lock(io);
    defer lock.unlock(io);
    var database = try @import("../index/postgres_track_store.zig").PostgresTrackStore.init(allocator, io, std.mem.span(url), 2);
    defer database.deinit();
    const pool = database.pool;
    try resetTestSchema(pool);
    var arena_state = std.heap.ArenaAllocator.init(allocator);
    defer arena_state.deinit();
    const arena = arena_state.allocator();
    var moderation: PostgresModerationLog = .{ .pool = pool, .track_collection = "fm.plyr.track" };

    const song = "at://did:plc:artist/fm.plyr.track/song";
    const other = "at://did:plc:other/fm.plyr.track/x";
    _ = try pool.exec("INSERT INTO plyr_index.track_records VALUES ($1,'did:plc:artist','a song',false),($2,'did:plc:other','x',false)", .{ song, other });
    const flag = try moderation.record(.{ .subject = song, .action = .flagged_by_scan, .actor = "scan:audd", .reason = "The Artist - A Song (0:00-3:00)" }, 0);
    _ = try moderation.record(.{ .subject = other, .action = .flagged_by_scan, .actor = "scan:audd" }, 0);

    // the rules runner leaves a verdict and closes it as itself
    const closed = try moderation.record(.{ .subject = song, .action = .acknowledged, .actor = "rule:own_work", .reason = "the matched recording is the uploader's own" }, 0);
    _ = try pool.exec("INSERT INTO plyr_moderation.rule_verdicts (subject_uri, opening_id, rule, verdict, mode, note, event_id) VALUES ($1,$2,'own_work','acknowledged','on','the matched recording is the uploader''s own',$3)", .{ song, flag, closed });
    var done = try moderation.queue(arena, .{ .limit = 50, .state = .done });
    try std.testing.expectEqualStrings("rule:own_work", done[0].closedBy.?);
    try std.testing.expectEqualStrings("own_work", done[0].rule.?.rule);

    // a person reopens it through their agent: it waits again with its original why
    _ = try moderation.record(.{ .subject = song, .action = .reopened, .actor = "did:plc:nate", .via = "claude" }, 0);
    var open = try moderation.queue(arena, .{ .limit = 50 });
    try std.testing.expectEqual(@as(usize, 2), open.len);
    try std.testing.expectEqualStrings(song, open[1].subject);
    try std.testing.expectEqualStrings("flagged_by_scan", open[1].why.?.action);
    try std.testing.expect(!open[1].reported);
    // the old verdict judged the review before; this one has none yet
    try std.testing.expect(open[1].rule == null);
    const history = try moderation.history(arena, song);
    try std.testing.expectEqualStrings("claude", history[history.len - 1].via.?);

    // one account's items
    const mine = try moderation.queue(arena, .{ .limit = 50, .owner = "did:plc:artist" });
    try std.testing.expectEqual(@as(usize, 1), mine.len);
    try std.testing.expectEqualStrings(song, mine[0].subject);
    done = try moderation.queue(arena, .{ .limit = 50, .state = .done });
    try std.testing.expectEqual(@as(usize, 0), done.len);
    open = try moderation.queue(arena, .{ .limit = 50, .source = .automatic });
    try std.testing.expectEqual(@as(usize, 2), open.len);
}
