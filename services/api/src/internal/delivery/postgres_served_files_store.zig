//! Decides which stored files are served and keeps `plyr_catalog.closed_files`;
//! the rules are in served_files.zig.

const std = @import("std");
const pg = @import("pg");

/// Whoever holds the files. An error means the answer isn't known.
pub const Audio = struct {
    context: *anyopaque,
    set_served_fn: *const fn (*anyopaque, file: []const u8, served: bool, turn: i64) anyerror!void,
    delete_fn: *const fn (*anyopaque, file: []const u8, turn: i64) anyerror!void,

    pub fn setServed(self: Audio, file: []const u8, served: bool, turn: i64) anyerror!void {
        return self.set_served_fn(self.context, file, served, turn);
    }

    /// Deletes a file that isn't served. Asking again is harmless.
    pub fn delete(self: Audio, file: []const u8, turn: i64) anyerror!void {
        return self.delete_fn(self.context, file, turn);
    }
};

pub const Settled = enum { opened, closed, failed, unchanged };

/// An account that named a file.
pub const Claim = struct { file: []const u8, owner_did: []const u8 };

pub const Error = error{ StoreUnavailable, CorruptProjection, OutOfMemory };

/// How long a file waits after the worker didn't answer.
const retry_us: i64 = 15 * std.time.us_per_s;

/// How long a file nothing needs is kept.
pub const keep_days = 30;

pub const PostgresServedFilesStore = struct {
    pool: *pg.Pool,

    /// Files whose tracks and state disagree: those someone waits to hear again, then
    /// those that went private, then new ones. A long import can't keep a file open.
    /// Allocations belong to `allocator` (use an arena per batch).
    pub fn due(self: PostgresServedFilesStore, allocator: std.mem.Allocator, now_us: i64, limit: u32) Error![]const []const u8 {
        const conn = self.pool.acquire() catch return error.StoreUnavailable;
        defer self.pool.release(conn);
        _ = conn.exec(returned_query, .{}) catch |err| return failed(conn, "returned accounts' files", err);
        var result = conn.query(due_query, .{ now_us - retry_us, @as(i64, limit) }) catch |err|
            return failed(conn, "files due", err);
        defer result.deinit();
        var files: std.ArrayList([]const u8) = .empty;
        while (result.next() catch return error.StoreUnavailable) |row| {
            const file = row.get([]const u8, 0) catch return error.CorruptProjection;
            try files.append(allocator, try allocator.dupe(u8, file));
        }
        return files.toOwnedSlice(allocator);
    }

    /// Looks at one file again and does what its tracks ask for now. The lock
    /// lasts through the worker's answer; if this server dies, it goes with the
    /// connection, and the turn guards against an ask still on its way.
    pub fn settle(self: PostgresServedFilesStore, file: []const u8, now_us: i64, audio: Audio) Error!Settled {
        const conn = self.pool.acquire() catch return error.StoreUnavailable;
        defer self.pool.release(conn);
        if (!try flag(conn, "SELECT pg_try_advisory_lock(hashtextextended('served-file:' || $1, 0))", file)) return .unchanged;
        defer _ = flag(conn, "SELECT pg_advisory_unlock(hashtextextended('served-file:' || $1, 0))", file) catch {};

        const serve = (try self.wanted(conn, file)) orelse return .unchanged;
        const turn = blk: {
            // its bytes may be gone, so the mirror copies the audio again
            if (serve) _ = conn.exec(recopy_query, .{file}) catch |err| return failed(conn, "file copies", err);
            var row = (conn.row(if (serve) open_query else close_query, .{file}) catch |err| return failed(conn, "file turn", err)) orelse
                return error.CorruptProjection;
            defer row.deinit() catch {};
            break :blk row.get(i64, 0) catch return error.CorruptProjection;
        };
        audio.setServed(file, serve, turn) catch {
            _ = conn.exec(if (serve) unopened_query else "UPDATE plyr_catalog.closed_files SET failed_at_us = $2 WHERE file_key = $1", .{ file, now_us }) catch |err|
                return failed(conn, "file retry", err);
            return .failed;
        };
        _ = conn.exec(if (serve)
            opened_query
        else
            "UPDATE plyr_catalog.closed_files SET applied = TRUE, failed_at_us = 0 WHERE file_key = $1", .{file}) catch |err|
            return failed(conn, "file state", err);
        return if (serve) .opened else .closed;
    }

    /// Files named by an account they aren't known to be from, whose own server
    /// can say. One that said no is asked again after as long as it has been, up to
    /// a day. Allocations belong to `allocator`.
    pub fn unproven(self: PostgresServedFilesStore, allocator: std.mem.Allocator, limit: u32) Error![]const Claim {
        const conn = self.pool.acquire() catch return error.StoreUnavailable;
        defer self.pool.release(conn);
        var result = conn.query(unproven_query, .{@as(i64, limit)}) catch |err| return failed(conn, "files to ask about", err);
        defer result.deinit();
        var claims: std.ArrayList(Claim) = .empty;
        while (result.next() catch return error.StoreUnavailable) |row| try claims.append(allocator, .{
            .file = try allocator.dupe(u8, row.get([]const u8, 0) catch return error.CorruptProjection),
            .owner_did = try allocator.dupe(u8, row.get([]const u8, 1) catch return error.CorruptProjection),
        });
        return claims.toOwnedSlice(allocator);
    }

    /// Keeps what the account's server said.
    pub fn answered(self: PostgresServedFilesStore, claim: Claim, has_it: bool) Error!void {
        const conn = self.pool.acquire() catch return error.StoreUnavailable;
        defer self.pool.release(conn);
        _ = conn.exec(answered_query, .{ claim.file, claim.owner_did, has_it }) catch |err| return failed(conn, "whose file it is", err);
    }

    /// Closed files to delete now: versions past their artist's room, and what
    /// nothing needs if it closed at `from` or later, a timestamp as Postgres
    /// reads it (null: none of those). Allocations belong to `allocator`.
    pub fn expired(self: PostgresServedFilesStore, allocator: std.mem.Allocator, from: ?[]const u8, now_us: i64, limit: u32) Error![]const []const u8 {
        const conn = self.pool.acquire() catch return error.StoreUnavailable;
        defer self.pool.release(conn);
        _ = conn.exec(unneeded_query, .{ from, now_us }) catch |err| return failed(conn, "files nothing needs", err);
        var result = conn.query(expired_query, .{ from, now_us, now_us - retry_us, @as(i64, limit) }) catch |err|
            return failed(conn, "files to delete", err);
        defer result.deinit();
        var files: std.ArrayList([]const u8) = .empty;
        while (result.next() catch return error.StoreUnavailable) |row| {
            const file = row.get([]const u8, 0) catch return error.CorruptProjection;
            try files.append(allocator, try allocator.dupe(u8, file));
        }
        return files.toOwnedSlice(allocator);
    }

    /// Deletes one file if it still should be. A track that names it from here on
    /// has to wait for `settle`, which can't start until this is over.
    pub fn delete(self: PostgresServedFilesStore, file: []const u8, from: ?[]const u8, now_us: i64, audio: Audio) Error!bool {
        const conn = self.pool.acquire() catch return error.StoreUnavailable;
        defer self.pool.release(conn);
        if (!try flag(conn, "SELECT pg_try_advisory_lock(hashtextextended('served-file:' || $1, 0))", file)) return false;
        defer _ = flag(conn, "SELECT pg_advisory_unlock(hashtextextended('served-file:' || $1, 0))", file) catch {};

        if (try self.wanted(conn, file) != null) return false;
        // counts as failed until the worker says otherwise, so a server that dies here leaves it to be asked again
        const turn = blk: {
            var row = (conn.row(delete_query, .{ from, now_us, now_us - retry_us, file }) catch |err| return failed(conn, "file delete", err)) orelse
                return false;
            defer row.deinit() catch {};
            break :blk row.get(i64, 0) catch return error.CorruptProjection;
        };
        audio.delete(file, turn) catch return false;
        _ = conn.exec("UPDATE plyr_catalog.closed_files SET failed_at_us = 0 WHERE file_key = $1", .{file}) catch |err|
            return failed(conn, "file deleted", err);
        return true;
    }

    /// Whether to serve the file, or null when it is as its tracks ask.
    fn wanted(_: PostgresServedFilesStore, conn: *pg.Conn, file: []const u8) Error!?bool {
        var row = (conn.row(wanted_query, .{file}) catch |err| return failed(conn, "file use", err)) orelse return null;
        defer row.deinit() catch {};
        return row.get(bool, 0) catch return error.CorruptProjection;
    }
};

fn flag(conn: *pg.Conn, query: []const u8, file: []const u8) Error!bool {
    var row = (conn.row(query, .{file}) catch |err| return failed(conn, "file lock", err)) orelse return error.CorruptProjection;
    defer row.deinit() catch {};
    return row.get(bool, 0) catch error.CorruptProjection;
}

fn failed(conn: *pg.Conn, what: []const u8, err: anyerror) Error {
    if (conn.err) |pg_err|
        std.log.err("{s}: {}: {s}", .{ what, err, pg_err.message })
    else
        std.log.err("{s}: {}", .{ what, err });
    return error.StoreUnavailable;
}

// An account that was gone when the table was made is back, so its files are
// handled like everyone's from here on.
const returned_query =
    \\WITH covers AS (UPDATE plyr_catalog.cover_files AS f SET left_behind = FALSE
    \\  FROM plyr_index.account_availability AS a
    \\  WHERE f.left_behind AND a.repo_did = f.owner_did AND a.available)
    \\UPDATE plyr_catalog.track_files AS f SET left_behind = FALSE
    \\FROM plyr_index.account_availability AS a
    \\WHERE f.left_behind AND a.repo_did = f.owner_did AND a.available
;

/// What names each file, a row for each kind of thing. A name from an account the
/// file isn't known to be from doesn't count (migration 0096). `used`: something public
/// does now. `unused`: everything that did is known not to be public now, or to
/// have named other audio for a day: someone
/// can be hours into the old one, or have it queued. Neither is a guess: a record
/// missing from the index makes both false, and nothing changes. A replaced cover
/// stays: pages and link previews elsewhere go on showing it.
fn usage(comptime filter: []const u8) []const u8 {
    const own = "\nWHERE f.proven" ++ (if (filter.len == 0) "" else " AND " ++ filter) ++ "\nGROUP BY f.file_key\nUNION ALL\n";
    const any = if (filter.len == 0) "f.file_key IS NOT NULL" else filter;
    return
    \\SELECT f.file_key,
    \\  COALESCE(bool_or(f.current AND a.available AND NOT v.deleted
    \\    AND v.audio_space IS NULL AND v.support_gate_type IS NULL), FALSE) AS used,
    \\  bool_and(COALESCE(v.deleted OR v.audio_space IS NOT NULL OR v.support_gate_type IS NOT NULL, FALSE)
    \\    OR COALESCE(NOT a.available, FALSE)
    \\    OR NOT f.current AND COALESCE(f.replaced_at <= now() - interval '1 day', FALSE))
    \\    AND bool_or(NOT f.left_behind) AS unused
    \\FROM plyr_catalog.track_files AS f
    \\LEFT JOIN plyr_index.track_records AS v ON v.record_uri = f.record_uri
    \\LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = f.owner_did
    ++ own ++
        // a cover shows while any record that names it exists, whoever may listen
        \\SELECT f.file_key,
        \\  COALESCE(bool_or(f.current AND a.available AND NOT COALESCE(v.deleted, l.deleted, p.deleted)), FALSE) AS used,
        \\  bool_and(COALESCE(v.deleted, l.deleted, p.deleted, FALSE) OR COALESCE(NOT a.available, FALSE))
        \\    AND bool_or(NOT f.left_behind) AS unused
        \\FROM plyr_catalog.cover_files AS f
        \\LEFT JOIN plyr_index.track_records AS v ON v.record_uri = f.record_uri
        \\LEFT JOIN plyr_index.list_records AS l ON l.record_uri = f.record_uri
        \\LEFT JOIN plyr_index.profile_records AS p ON p.record_uri = f.record_uri
        \\LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = f.owner_did
    ++ own ++
        // someone's picture and what they put behind their page, unless it is
        // someone else's cover: then that artist's records decide. most people's
        // pictures aren't here: the worker reads those off their own profile
        // (services/audio/src/images.ts, `pictureOf`)
        \\SELECT f.file_key, TRUE, TRUE FROM (
        \\  SELECT plyr_catalog.cover_key(avatar_url) AS file_key, did FROM plyr_index.actor_identities
        \\    WHERE avatar_url NOT LIKE 'https://cdn.bsky.app/%'
        \\  UNION ALL SELECT plyr_catalog.cover_key(value #>> '{backdrop,image}'), owner_did FROM plyr_account.preferences) AS f
        \\WHERE (plyr_catalog.is_own_file(f.file_key, f.did)
        \\  OR NOT EXISTS (SELECT 1 FROM plyr_catalog.cover_files AS n WHERE n.file_key = f.file_key AND n.proven))
    ++ " AND " ++ any ++ "\nUNION ALL\n" ++
        // the atlas's one picture of every cover, while each of them is served
        \\SELECT f.file_key, NOT f.outdated, TRUE FROM (
        \\  SELECT plyr_catalog.cover_key(body #>> '{sheet,src}') AS file_key, plyr_catalog.sheet_outdated(body -> 'sheet') AS outdated
        \\  FROM plyr_index.atlas_snapshots) AS f
    ++ "\nWHERE " ++ any ++ "\nUNION ALL\n" ++
        // a served file no record ever named was one of those three. maps are kept
        // for an hour by whoever read them, so the last sheet outlives its map a little
        \\SELECT f.file_key, FALSE, COALESCE((SELECT built_at < now() - interval '2 hours' FROM plyr_index.atlas_snapshots), FALSE)
        \\FROM (SELECT o.file_key FROM plyr_catalog.open_files AS o
        \\  WHERE NOT EXISTS (SELECT 1 FROM plyr_catalog.track_files AS t WHERE t.file_key = o.file_key)
        \\    AND NOT EXISTS (SELECT 1 FROM plyr_catalog.cover_files AS t WHERE t.file_key = o.file_key)
        \\    AND NOT EXISTS (SELECT 1 FROM plyr_index.atlas_snapshots AS m WHERE plyr_catalog.cover_key(m.body #>> '{sheet,src}') = o.file_key)) AS f
    ++ "\nWHERE " ++ any;
}

const unproven_query =
    \\SELECT f.file_key, f.owner_did FROM (
    \\  SELECT file_key, owner_did, named_at, asked_at, proven, current FROM plyr_catalog.track_files
    \\  UNION ALL SELECT file_key, owner_did, named_at, asked_at, proven, current FROM plyr_catalog.cover_files) AS f
    \\JOIN plyr_index.account_availability AS a ON a.repo_did = f.owner_did AND a.available
    \\WHERE NOT f.proven AND f.current AND (f.file_key LIKE 'audio/%' OR f.file_key LIKE 'images/%')
    \\  AND (f.asked_at IS NULL OR now() - f.asked_at > GREATEST(interval '1 minute', LEAST(interval '1 day', f.asked_at - f.named_at)))
    \\GROUP BY f.file_key, f.owner_did
    \\ORDER BY min(f.asked_at) NULLS FIRST, min(f.named_at) LIMIT $1
;

const answered_query =
    \\WITH covers AS (UPDATE plyr_catalog.cover_files SET proven = $3, asked_at = now()
    \\  WHERE file_key = $1 AND owner_did = $2 AND NOT proven)
    \\UPDATE plyr_catalog.track_files SET proven = $3, asked_at = now()
    \\WHERE file_key = $1 AND owner_did = $2 AND NOT proven
;

fn disagreeing(comptime column: []const u8, comptime filter: []const u8) []const u8 {
    return "SELECT " ++ column ++ " FROM (SELECT file_key, bool_or(used) AS used, bool_and(unused) AS unused FROM (\n" ++
        usage(filter) ++ "\n) AS named GROUP BY file_key) AS u\n" ++
        \\LEFT JOIN plyr_catalog.closed_files AS c USING (file_key)
        \\LEFT JOIN plyr_catalog.open_files AS o USING (file_key)
        \\WHERE (u.used AND NOT COALESCE(o.applied, FALSE) OR NOT u.used AND u.unused AND NOT COALESCE(c.applied, FALSE))
    ;
}

const due_query = disagreeing("u.file_key", "") ++ "\n" ++
    \\  AND GREATEST(c.failed_at_us, o.failed_at_us, 0) <= $1
    \\ORDER BY (u.used AND c.file_key IS NOT NULL) DESC, u.used, GREATEST(c.failed_at_us, o.failed_at_us, 0), u.file_key
    \\LIMIT $2
;

const wanted_query = disagreeing("u.used", "f.file_key = $1");

// Unconfirmed until the worker answers, whichever way it is asked.
const close_query =
    \\WITH shut AS (DELETE FROM plyr_catalog.open_files WHERE file_key = $1)
    \\INSERT INTO plyr_catalog.closed_files (file_key) VALUES ($1)
    \\ON CONFLICT (file_key) DO UPDATE SET applied = FALSE
    \\RETURNING nextval('plyr_catalog.file_turns')
;

// Needed again, so its 30 days start over if this never reaches the worker.
const open_query =
    \\WITH reopened AS (
    \\  UPDATE plyr_catalog.closed_files SET applied = FALSE, closed_at = now(), unneeded_since = NULL, deleted_at = NULL
    \\  WHERE file_key = $1)
    \\SELECT nextval('plyr_catalog.file_turns')
;

const opened_query =
    \\WITH reopened AS (DELETE FROM plyr_catalog.closed_files WHERE file_key = $1)
    \\INSERT INTO plyr_catalog.open_files (file_key, applied) VALUES ($1, TRUE)
    \\ON CONFLICT (file_key) DO UPDATE SET applied = TRUE, failed_at_us = 0
;

const unopened_query =
    \\INSERT INTO plyr_catalog.open_files (file_key, failed_at_us) VALUES ($1, $2)
    \\ON CONFLICT (file_key) DO UPDATE SET applied = FALSE, failed_at_us = $2
;

const recopy_query =
    \\DELETE FROM plyr_index.track_delivery_origins AS d USING plyr_catalog.closed_files AS c
    \\WHERE c.file_key = $1 AND c.deleted_at IS NOT NULL AND d.service = 'r2' AND 'audio/' || d.artifact_cid = c.file_key
;

/// Every track (or album, or playlist) that named the closed file `c` is gone
/// for good: deleted, shared with fewer people from the artist's own server, or
/// its account deleted. A paused account keeps its files, and so does a record
/// this index doesn't have, and a public track the audio it had before: those
/// are its versions (postgres_track_versions.zig). The first plyr.fm's files are never deleted.
const unneeded =
    \\(c.applied AND c.file_key NOT LIKE 'old/%' AND c.file_key NOT LIKE 'old-images/%'
    \\  AND EXISTS (SELECT 1 FROM plyr_catalog.track_files AS f WHERE f.file_key = c.file_key
    \\    UNION ALL SELECT 1 FROM plyr_catalog.cover_files AS f WHERE f.file_key = c.file_key)
    \\  AND NOT EXISTS (
    \\    SELECT 1 FROM plyr_catalog.track_files AS f
    \\    LEFT JOIN plyr_index.track_records AS v ON v.record_uri = f.record_uri
    \\    LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = f.owner_did
    \\    WHERE f.file_key = c.file_key AND f.proven AND (f.left_behind OR NOT COALESCE(a.unavailable_reason = 'deleted'
    \\      OR a.available AND (v.deleted OR v.audio_space IS NOT NULL), FALSE)))
    \\  AND NOT EXISTS (
    \\    SELECT 1 FROM plyr_catalog.cover_files AS f
    \\    LEFT JOIN plyr_index.track_records AS v ON v.record_uri = f.record_uri
    \\    LEFT JOIN plyr_index.list_records AS l ON l.record_uri = f.record_uri
    \\    LEFT JOIN plyr_index.profile_records AS p ON p.record_uri = f.record_uri
    \\    LEFT JOIN plyr_index.account_availability AS a ON a.repo_did = f.owner_did
    \\    WHERE f.file_key = c.file_key AND f.proven AND (f.left_behind OR NOT COALESCE(a.unavailable_reason = 'deleted'
    \\      OR a.available AND COALESCE(v.deleted, l.deleted, p.deleted), FALSE))))
;

const unneeded_query =
    \\UPDATE plyr_catalog.closed_files AS k
    \\SET unneeded_since = CASE WHEN n.now THEN to_timestamp($2::bigint / 1000000.0) END
    \\FROM (SELECT c.file_key,
++ " " ++ unneeded ++ " AS now FROM plyr_catalog.closed_files AS c\n" ++
    \\  WHERE c.closed_at >= $1::text::timestamptz AND c.deleted_at IS NULL) AS n
    \\WHERE k.file_key = n.file_key AND n.now = (k.unneeded_since IS NULL)
;

/// Every track that named the closed file `c` had it as a version that went past
/// its artist's room a day ago (postgres_track_versions.zig). One put back since
/// is playing, or was replaced later than it was dropped.
const past_room =
    \\(c.applied AND c.file_key NOT LIKE 'old/%'
    \\  AND EXISTS (SELECT 1 FROM plyr_catalog.track_versions AS d WHERE c.file_key = ANY (d.file_keys) AND d.dropped_at IS NOT NULL)
    \\  AND EXISTS (SELECT 1 FROM plyr_catalog.track_files AS f WHERE f.file_key = c.file_key AND f.proven)
    \\  AND NOT EXISTS (
    \\    SELECT 1 FROM plyr_catalog.track_files AS f
    \\    LEFT JOIN plyr_catalog.track_versions AS d ON d.record_uri = f.record_uri AND f.file_key = ANY (d.file_keys)
    \\    WHERE f.file_key = c.file_key AND f.proven AND (NOT f.current AND d.dropped_at > d.replaced_at
    \\      AND d.dropped_at <= to_timestamp($2::bigint / 1000000.0) - interval '1 day') IS NOT TRUE))
;

const expires =
    \\c.failed_at_us <= $3 AND (c.deleted_at IS NULL OR c.failed_at_us > 0)
    \\  AND (c.closed_at >= $1::text::timestamptz AND c.unneeded_since <= to_timestamp($2::bigint / 1000000.0)
++ std.fmt.comptimePrint(" - interval '{d} days'\n  AND ", .{keep_days}) ++ unneeded ++ "\n  OR " ++ past_room ++ ")";

const expired_query = "SELECT c.file_key FROM plyr_catalog.closed_files AS c WHERE " ++ expires ++
    "\nORDER BY c.unneeded_since, c.file_key LIMIT $4";

const delete_query = "UPDATE plyr_catalog.closed_files AS c SET deleted_at = now(), failed_at_us = $2 WHERE c.file_key = $4 AND " ++ expires ++
    "\nRETURNING nextval('plyr_catalog.file_turns')";

/// Stands in for the audio worker: refuses older turns, as it does.
const FakeAudio = struct {
    served: std.StringHashMapUnmanaged(struct { yes: bool, turn: i64 }) = .empty,
    asked: usize = 0,
    deleted: usize = 0,
    /// asked to delete it, but the answer got lost
    deaf: bool = false,
    down: bool = false,
    /// runs while an ask is on its way
    meanwhile: ?*const fn (*pg.Pool) anyerror!void = null,
    pool: *pg.Pool,

    fn audio(self: *FakeAudio) Audio {
        return .{ .context = self, .set_served_fn = setServed, .delete_fn = delete };
    }

    fn setServed(context: *anyopaque, file: []const u8, yes: bool, turn: i64) anyerror!void {
        const self: *FakeAudio = @ptrCast(@alignCast(context));
        self.asked += 1;
        if (self.meanwhile) |run| {
            self.meanwhile = null;
            try run(self.pool);
        }
        if (self.down) return error.WorkerUnavailable;
        const entry = try self.served.getOrPut(std.testing.allocator, file);
        if (!entry.found_existing) entry.key_ptr.* = try std.testing.allocator.dupe(u8, file);
        if (entry.found_existing and entry.value_ptr.turn > turn) return error.WorkerRefused;
        entry.value_ptr.* = .{ .yes = yes, .turn = turn };
    }

    fn delete(context: *anyopaque, file: []const u8, turn: i64) anyerror!void {
        const self: *FakeAudio = @ptrCast(@alignCast(context));
        const entry = self.served.getPtr(file) orelse return error.WorkerRefused;
        if (entry.yes or entry.turn > turn) return error.WorkerRefused;
        entry.turn = turn;
        if (self.deaf) return error.WorkerUnavailable;
        self.deleted += 1;
    }

    fn serves(self: *FakeAudio, file: []const u8) bool {
        return if (self.served.get(file)) |state| state.yes else true;
    }

    /// Whether the worker serves it once a file needs a yes.
    fn open(self: *FakeAudio, file: []const u8) bool {
        return if (self.served.get(file)) |state| state.yes else false;
    }

    fn deinit(self: *FakeAudio) void {
        var keys = self.served.keyIterator();
        while (keys.next()) |key| std.testing.allocator.free(key.*);
        self.served.deinit(std.testing.allocator);
    }
};

const Fixture = struct {
    pool: *pg.Pool,
    store: PostgresServedFilesStore,
    fake: *FakeAudio,
    now_us: i64 = 100 * std.time.us_per_s,

    /// What the loop does until nothing is left, one retry period later.
    fn sweep(self: *Fixture) !void {
        self.now_us += retry_us;
        while (true) {
            var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
            defer arena.deinit();
            var changed = false;
            for (try self.store.due(arena.allocator(), self.now_us, 20)) |file| {
                changed = switch (try self.store.settle(file, self.now_us, self.fake.audio())) {
                    .opened, .closed => true,
                    .failed, .unchanged => changed,
                };
            }
            if (!changed) return;
        }
    }

    /// What the loop does with files nothing needs, `days` later.
    fn expire(self: *Fixture, days: i64) !usize {
        return self.past("2000-01-01", days);
    }

    fn past(self: *Fixture, from: ?[]const u8, days: i64) !usize {
        self.now_us += days * std.time.us_per_day + retry_us;
        var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
        defer arena.deinit();
        var gone: usize = 0;
        for (try self.store.expired(arena.allocator(), from, self.now_us, 20)) |file| {
            if (try self.store.delete(file, from, self.now_us, self.fake.audio())) gone += 1;
        }
        return gone;
    }

    fn publish(self: *Fixture, comptime did: []const u8, comptime rkey: []const u8, url: ?[]const u8, blob: ?[]const u8) !void {
        _ = try self.pool.exec(
            \\INSERT INTO plyr_index.track_records (record_uri, record_cid, owner_did, collection, rkey, title, artist_name,
            \\  file_type, record_created_at, audio_url, audio_blob_cid, audio_blob_media_type, audio_blob_size,
            \\  deleted, commit_rev, indexed_at_us)
            \\VALUES ('at://' || $1::text || '/c/' || $2::text, 'cid', $1, 'c', $2, 'title', 'artist', 'mp3', 'now', $3, $4::text,
            \\  CASE WHEN $4::text IS NULL THEN NULL ELSE 'audio/mpeg' END, CASE WHEN $4::text IS NULL THEN NULL ELSE 1 END, FALSE, 'r', 1)
            \\ON CONFLICT (record_uri) DO UPDATE SET record_cid = 'cid', title = 'title', artist_name = 'artist', file_type = 'mp3',
            \\  record_created_at = 'now', audio_url = EXCLUDED.audio_url, audio_blob_cid = EXCLUDED.audio_blob_cid,
            \\  audio_blob_media_type = EXCLUDED.audio_blob_media_type, audio_blob_size = EXCLUDED.audio_blob_size,
            \\  audio_space = NULL, support_gate_type = NULL, deleted = FALSE
        , .{ @as([]const u8, did), @as([]const u8, rkey), url, blob });
    }

    fn delete(self: *Fixture, comptime did: []const u8, comptime rkey: []const u8) !void {
        _ = try self.pool.exec(delete_sql, .{@as([]const u8, "at://" ++ did ++ "/c/" ++ rkey)});
    }

    fn account(self: *Fixture, comptime did: []const u8, available: bool) !void {
        _ = try self.pool.exec(
            \\INSERT INTO plyr_index.account_availability (repo_did, available, unavailable_reason, evidence_source, pds_origin, observed_at_us)
            \\VALUES ($1, $2::boolean, CASE WHEN $2::boolean THEN NULL ELSE 'deactivated' END, 'current_pds', 'https://pds.example', 1)
            \\ON CONFLICT (repo_did) DO UPDATE SET available = EXCLUDED.available, unavailable_reason = EXCLUDED.unavailable_reason
        , .{ @as([]const u8, did), available });
    }

    fn hasSheet(self: *Fixture) !bool {
        var row = (try self.pool.row("SELECT body::jsonb ? 'sheet' FROM (" ++
            @import("../metrics/postgres_platform_stats_store.zig").atlas_query ++ ") AS m(body)", .{"c"})).?;
        defer row.deinit() catch {};
        return row.get(bool, 0);
    }

    /// Whether a public track reads as not playable yet.
    fn hidden(self: *Fixture, comptime uri: []const u8) !bool {
        var row = (try self.pool.row("SELECT " ++ comptime @import("postgres_mirror_store.zig").fileClosed("v") ++
            " FROM plyr_index.track_records AS v WHERE v.record_uri = $1", .{@as([]const u8, uri)})).?;
        defer row.deinit() catch {};
        return row.get(bool, 0);
    }
};

const delete_sql =
    \\UPDATE plyr_index.track_records SET record_cid = NULL, title = NULL, artist_name = NULL, file_type = NULL,
    \\  record_created_at = NULL, audio_url = NULL, image_url = NULL, audio_blob_cid = NULL, audio_blob_media_type = NULL,
    \\  audio_blob_size = NULL, support_gate_type = NULL, audio_space = NULL, deleted = TRUE
    \\WHERE record_uri = $1
;

const day_later = "UPDATE plyr_catalog.track_files SET replaced_at = replaced_at - interval '1 day'";

const cid_a = "b" ++ @as([58]u8, @splat('a'));
const cid_b = "b" ++ @as([58]u8, @splat('c'));
const media = "media/" ++ @as([64]u8, @splat('0')) ++ "/01234567-89ab-cdef-0123-456789abcdef";

/// an upload by did:eve
const eves = "media/2e968c446f32af7d995045a50104c872557534f847cae57341e4081cfa8ccbe6/01234567-89ab-cdef-0123-456789abcdef";

test "a file is served exactly while a public track may use it" {
    const postgres_test_lock = @import("../testing/postgres_lock.zig");
    const url_z = std.c.getenv("PLYR_ZIG_TEST_DATABASE_URL") orelse return error.SkipZigTest;
    const allocator = std.testing.allocator;
    var threaded = std.Io.Threaded.init(allocator, .{});
    defer threaded.deinit();
    const io = threaded.io();
    postgres_test_lock.lock(io);
    defer postgres_test_lock.unlock(io);
    var pool = try pg.Pool.initUri(io, allocator, try std.Uri.parse(std.mem.span(url_z)), .{ .size = 2 });
    defer pool.deinit();
    var name = (try pool.row("SELECT current_database()", .{})).?;
    const safe = std.mem.eql(u8, try name.get([]const u8, 0), "zig_test");
    try name.deinit();
    if (!safe) return error.UnsafeTestDatabase;
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_index CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_index", .{});
    try @import("postgres_mirror_store.zig").createTestTables(pool);
    // the real migration makes these below
    _ = try pool.exec("DROP TABLE plyr_catalog.track_files, plyr_catalog.closed_files", .{});
    try @import("../projection/postgres_track_store.zig").createTestTable(pool);
    try @import("../account/postgres_availability_store.zig").createTestTable(pool);
    _ = try pool.exec("CREATE TABLE plyr_catalog.legacy_audio_copies (legacy_url text PRIMARY KEY, origin_url text NOT NULL)", .{});
    _ = try pool.exec("INSERT INTO plyr_catalog.legacy_audio_copies VALUES ('https://api.plyr.fm/audio/old', 'https://plyr-next-audio.x.workers.dev/audio/" ++ cid_b ++ "')", .{});

    var fake: FakeAudio = .{ .pool = pool };
    defer fake.deinit();
    var f: Fixture = .{ .pool = pool, .store = .{ .pool = pool }, .fake = &fake };

    // there before the table: a live track, and one whose account is gone
    try f.account("did:a", true);
    try f.account("did:b", true);
    try f.account("did:away", false);
    try f.publish("did:a", "1", null, cid_a);
    try f.publish("did:away", "1", "https://media.plyr.fm/" ++ media ++ "?download=1", null);
    _ = try pool.exec(@embedFile("migration_0090_track_files"), .{});
    try @import("../projection/postgres_list_store.zig").createTestTables(pool);
    try @import("../identity/postgres_actor_identity_store.zig").createTestTable(pool);
    try @import("../projection/postgres_profile_store.zig").createTestTable(pool);
    _ = try pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{});
    defer _ = pool.exec("DROP SCHEMA IF EXISTS plyr_account CASCADE", .{}) catch null;
    _ = try pool.exec("CREATE SCHEMA plyr_account", .{});
    _ = try pool.exec("CREATE TABLE plyr_account.preferences (owner_did text PRIMARY KEY, value jsonb NOT NULL)", .{});
    _ = try pool.exec("CREATE TABLE plyr_index.atlas_snapshots (id smallint PRIMARY KEY, body jsonb NOT NULL, built_at timestamptz NOT NULL)", .{});
    _ = try pool.exec(@embedFile("migration_0092_cover_files"), .{});
    _ = try pool.exec(@embedFile("migration_0093_closed_files_go"), .{});
    // the first plyr.fm's pictures: a track's by its folder, an album's only in our table, and an artist's
    _ = try pool.exec("CREATE TABLE plyr_catalog.legacy_album_covers (record_uri text PRIMARY KEY, cover_url text NOT NULL)", .{});
    _ = try pool.exec("INSERT INTO plyr_catalog.legacy_album_covers VALUES ('at://did:a/l/old', 'https://pub-308b393655d9474fa790a0ff4200a3ca.r2.dev/album01.png')", .{});
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://images.plyr.fm/images/song01.jpeg' WHERE record_uri = 'at://did:a/c/1'", .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.list_records (record_uri, record_cid, owner_did, collection, rkey, list_type, name, record_created_at, deleted, commit_rev, indexed_at_us)
        \\VALUES ('at://did:a/l/old', 'cid', 'did:a', 'l', 'old', 'album', 'album', 'now', FALSE, 'r', 1)
    , .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.profile_records (record_uri, record_cid, owner_did, collection, rkey, avatar, record_created_at, deleted, commit_rev, indexed_at_us)
        \\VALUES ('at://did:a/p/self', 'cid', 'did:a', 'p', 'self', 'https://pub-7ea7ea9a6f224f4f8c0321a2bb008c5a.r2.dev/images/face01_thumb.webp', 'now', FALSE, 'r', 1)
    , .{});
    _ = try pool.exec(@embedFile("migration_0094_open_files"), .{});
    _ = try pool.exec(@embedFile("migration_0095_track_versions"), .{});
    _ = try pool.exec(@embedFile("migration_0096_own_files"), .{});
    _ = try pool.exec(@embedFile("migration_0097_version_room"), .{});
    // everyone here has their own copy; the next test is about those who don't
    _ = try pool.exec("ALTER TABLE plyr_catalog.track_files ALTER COLUMN proven SET DEFAULT TRUE", .{});
    _ = try pool.exec("ALTER TABLE plyr_catalog.cover_files ALTER COLUMN proven SET DEFAULT TRUE", .{});
    try f.sweep();
    // the worker hears about everything public, and nothing else: the account that is gone keeps its file closed to come
    for ([_][]const u8{ "audio/" ++ cid_a, "old-images/song01", "old-images/album01", "old-images/face01" }) |file|
        try std.testing.expect(fake.open(file));
    try std.testing.expect(!fake.open(media));
    try std.testing.expectEqual(@as(usize, 4), fake.asked);
    try f.sweep();
    try std.testing.expectEqual(@as(usize, 4), fake.asked);

    // each goes when what named it does
    _ = try pool.exec("UPDATE plyr_index.profile_records SET avatar = 'https://cdn.bsky.app/img/avatar/plain/did:a/bafkreiface@jpeg'", .{});
    try f.sweep();
    try std.testing.expect(fake.open("old-images/face01")); // replaced, not gone: as with a track's old audio
    _ = try pool.exec("UPDATE plyr_index.profile_records SET record_cid = NULL, avatar = NULL, record_created_at = NULL, deleted = TRUE", .{});
    _ = try pool.exec("UPDATE plyr_index.list_records SET record_cid = NULL, list_type = NULL, name = NULL, record_created_at = NULL, deleted = TRUE", .{});
    try f.sweep();
    try std.testing.expect(!fake.open("old-images/face01"));
    try std.testing.expect(!fake.open("old-images/album01"));
    try std.testing.expect(fake.open("old-images/song01"));

    // the atlas's sheet: the last one stays while its map may still be in a cache
    const sheets = [_][]const u8{ "images/bafkrei" ++ @as([52]u8, @splat('e')), "images/bafkrei" ++ @as([52]u8, @splat('f')) };
    for (sheets) |sheet| {
        _ = try pool.exec(
            \\INSERT INTO plyr_index.atlas_snapshots VALUES (1, jsonb_build_object('sheet', jsonb_build_object('src', 'https://media.plyr.fm/' || $1::text)), now())
            \\ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body, built_at = now()
        , .{sheet});
        try f.sweep();
        try std.testing.expect(fake.open(sheet));
    }
    try std.testing.expect(fake.open(sheets[0]));
    _ = try pool.exec("UPDATE plyr_index.atlas_snapshots SET built_at = now() - interval '3 hours'", .{});
    try f.sweep();
    try std.testing.expect(!fake.open(sheets[0]));
    try std.testing.expect(fake.open(sheets[1]));
    _ = try pool.exec("CREATE TABLE plyr_index.track_policies (record_uri text PRIMARY KEY, visibility text)", .{});
    // it goes, and leaves the map, while a cover in it isn't served
    _ = try pool.exec("UPDATE plyr_index.atlas_snapshots SET body = jsonb_set(body, '{sheet,urls}', '[\"https://images.plyr.fm/images/song01.jpeg\", \"https://images.plyr.fm/images/face01_thumb.webp\"]')", .{});
    try f.sweep();
    try std.testing.expect(!fake.open(sheets[1]));
    try std.testing.expect(!try f.hasSheet());
    _ = try pool.exec("UPDATE plyr_index.atlas_snapshots SET body = body #- '{sheet,urls,1}'", .{});
    try f.sweep();
    try std.testing.expect(fake.open(sheets[1]));
    try std.testing.expect(try f.hasSheet());
    // between two maps, a track that isn't public leaves it, and a replaced cover isn't pointed at
    try f.account("did:plc:zed", true);
    try f.publish("did:plc:zed", "1", "https://elsewhere.example/x.mp3", null);
    try f.publish("did:plc:zed", "2", "https://elsewhere.example/x.mp3", null);
    try f.publish("did:plc:zed", "3", "https://elsewhere.example/x.mp3", null);
    _ = try pool.exec("INSERT INTO plyr_index.track_policies VALUES ('at://did:plc:zed/c/3', 'private')", .{});
    _ = try pool.exec(
        \\UPDATE plyr_index.atlas_snapshots SET body = body || '{"meta": {"nTracks": 4, "generatedAt": "now"}, "artists": [{"did": "did:plc:gone"}, {"did": "did:plc:zed"}], "points": [
        \\  {"id": "trk_zed.1", "thumb": "https://images.plyr.fm/images/song01.jpeg"},
        \\  {"id": "trk_zed.2", "thumb": "https://images.plyr.fm/images/replaced.jpeg"},
        \\  {"id": "trk_zed.3", "thumb": ""}, {"id": "trk_zed.gone", "thumb": ""}]}'
    , .{});
    var map = (try pool.row("SELECT (body::jsonb -> 'points')::text || (body::jsonb -> 'meta' ->> 'nTracks') || (body::jsonb -> 'artists')::text FROM (" ++
        @import("../metrics/postgres_platform_stats_store.zig").atlas_query ++ ") AS m(body)", .{"c"})).?;
    try std.testing.expectEqualStrings(
        \\[{"id": "trk_zed.1", "thumb": "https://images.plyr.fm/images/song01.jpeg"}, {"id": "trk_zed.2", "thumb": ""}]2[{"did": "did:plc:zed"}]
    , try map.get([]const u8, 0));
    try map.deinit();
    _ = try pool.exec("DELETE FROM plyr_index.track_records WHERE owner_did = 'did:plc:zed'", .{});
    // an index being rebuilt has no map, which proves nothing
    _ = try pool.exec("DELETE FROM plyr_index.atlas_snapshots", .{});
    try f.sweep();
    try std.testing.expect(fake.open(sheets[1]));
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = NULL", .{});

    // shared by another artist: it stays while either is public
    try f.publish("did:b", "1", "https://media.plyr.fm/audio/" ++ cid_a, null);
    try f.delete("did:a", "1");
    try f.sweep();
    try std.testing.expect(fake.open("audio/" ++ cid_a));
    try std.testing.expect(!fake.open("old-images/song01"));
    fake.asked = 0;
    _ = try pool.exec("UPDATE plyr_index.track_records SET audio_url = NULL, audio_space = 'at://space' WHERE owner_did = 'did:b'", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try std.testing.expectEqual(@as(usize, 1), fake.asked);
    // a track shared with some people isn't waiting for the public file
    var waiting = (try pool.row("SELECT " ++ comptime @import("postgres_mirror_store.zig").awaitingCopy("v") ++
        " FROM plyr_index.track_records AS v WHERE v.owner_did = 'did:b'", .{})).?;
    try std.testing.expect(!try waiting.get(bool, 0));
    try waiting.deinit();

    // public again: it waits until the worker says yes, however long that takes
    fake.down = true;
    try f.publish("did:a", "1", null, cid_a);
    try std.testing.expect(try f.hidden("at://did:a/c/1"));
    try f.sweep();
    try std.testing.expect(try f.hidden("at://did:a/c/1"));
    fake.down = false;
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try std.testing.expect(!try f.hidden("at://did:a/c/1"));

    // among many new files, one that went private closes first
    try f.publish("did:b", "3", null, "b" ++ @as([58]u8, @splat('a' + 3)));
    try f.publish("did:b", "4", null, "b" ++ @as([58]u8, @splat('a' + 4)));
    try f.delete("did:a", "1");
    {
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const due = try f.store.due(arena.allocator(), f.now_us, 20);
        try std.testing.expectEqual(@as(usize, 3), due.len);
        try std.testing.expectEqualStrings("audio/" ++ cid_a, due[0]);
    }
    try f.publish("did:a", "1", null, cid_a);
    try f.delete("did:b", "3");
    try f.delete("did:b", "4");
    try f.sweep();

    // the account goes and comes back
    try f.account("did:a", false);
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try f.account("did:a", true);
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));

    // a record this index lost proves nothing, in either direction
    _ = try pool.exec("DELETE FROM plyr_index.track_records WHERE owner_did = 'did:a'", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try f.publish("did:a", "1", null, cid_a);

    // public again while the worker is being told to stop: it ends up served
    fake.meanwhile = struct {
        fn run(p: *pg.Pool) !void {
            _ = try p.exec("UPDATE plyr_index.track_records SET record_cid = 'cid', title = 't', artist_name = 'a', file_type = 'mp3', record_created_at = 'now', audio_blob_cid = '" ++
                cid_a ++ "', audio_blob_media_type = 'audio/mpeg', audio_blob_size = 1, deleted = FALSE WHERE record_uri = 'at://did:a/c/1'", .{});
        }
    }.run;
    try f.delete("did:a", "1");
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try std.testing.expect(!try f.hidden("at://did:a/c/1"));

    // private again while the worker is being told to start: it ends up closed
    try f.delete("did:a", "1");
    try f.sweep();
    fake.meanwhile = struct {
        fn run(p: *pg.Pool) !void {
            _ = try p.exec(delete_sql, .{@as([]const u8, "at://did:a/c/1")});
        }
    }.run;
    try f.publish("did:a", "1", null, cid_a);
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));

    // another server has the file: this one leaves it alone
    try f.publish("did:a", "1", null, cid_a);
    {
        const other = try pool.acquire();
        defer pool.release(other);
        try std.testing.expect(try flag(other, "SELECT pg_try_advisory_lock(hashtextextended('served-file:' || $1, 0))", "audio/" ++ cid_a));
        const asked = fake.asked;
        try std.testing.expectEqual(Settled.unchanged, try f.store.settle("audio/" ++ cid_a, f.now_us, fake.audio()));
        try std.testing.expectEqual(asked, fake.asked);
        try std.testing.expect(try flag(other, "SELECT pg_advisory_unlock(hashtextextended('served-file:' || $1, 0))", "audio/" ++ cid_a));
    }
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));

    // replaced while public: the old audio plays for whoever is listening, and
    // closes a day later, unless another track plays it
    try f.publish("did:a", "1", "https://api.plyr.fm/audio/old", null);
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    _ = try pool.exec(day_later, .{});
    try f.publish("did:b", "3", null, cid_a);
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try f.delete("did:b", "3");
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try std.testing.expect(fake.serves("audio/" ++ cid_b));
    // put back, the track plays it again once it's served; then replaced again
    try f.publish("did:a", "1", null, cid_a);
    try std.testing.expect(try f.hidden("at://did:a/c/1"));
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try std.testing.expect(!try f.hidden("at://did:a/c/1"));
    try f.publish("did:a", "1", "https://api.plyr.fm/audio/old", null);
    // the index lost the record, which changes nothing about what replaced it
    _ = try pool.exec(day_later, .{});
    _ = try pool.exec("DELETE FROM plyr_index.track_records WHERE owner_did = 'did:a'", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try std.testing.expect(fake.serves("audio/" ++ cid_b));
    try f.publish("did:a", "1", "https://api.plyr.fm/audio/old", null);
    // it all goes with its track, and only the audio the track has now comes back
    try f.delete("did:a", "1");
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try std.testing.expect(!fake.serves("audio/" ++ cid_b));
    try f.publish("did:a", "1", "https://api.plyr.fm/audio/old", null);
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ cid_a));
    try std.testing.expect(fake.serves("audio/" ++ cid_b));
    try std.testing.expect(!try f.hidden("at://did:a/c/1"));

    // files of an account that was already gone wait for a decision about them,
    // until it comes back
    try std.testing.expect(fake.serves(media));
    try f.account("did:away", true);
    try f.sweep();
    try std.testing.expect(fake.serves(media));
    try f.delete("did:away", "1");
    try f.sweep();
    try std.testing.expect(!fake.serves(media));

    // the first plyr.fm's files, by either address they had
    const old = "old/0123456789abcdef.mp3";
    try f.publish("did:b", "3", "https://audio.plyr.fm/audio/0123456789abcdef.mp3", null);
    _ = try pool.exec(@embedFile("migration_0091_old_site_files"), .{});
    try f.publish("did:a", "3", "https://pub-d4ed8a1e39d44dac85263d86ad5676fd.r2.dev/audio/0123456789abcdef.mp3", null);
    try f.delete("did:b", "3");
    try f.sweep();
    try std.testing.expect(fake.serves(old));
    try f.delete("did:a", "3");
    try f.sweep();
    try std.testing.expect(!fake.serves(old));

    // a cover: shared by a track and an album, and by a track only some may play
    const cover = "bafkrei" ++ @as([52]u8, @splat('d'));
    try f.publish("did:a", "4", null, cid_a);
    try f.publish("did:b", "4", null, cid_b);
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did:a&cid=" ++ cover ++ "' WHERE record_uri = 'at://did:a/c/4'", .{});
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://media.plyr.fm/images/" ++ cover ++ "?did=did:a', support_gate_type = 'any' WHERE record_uri = 'at://did:b/c/4'", .{});
    _ = try pool.exec(
        \\INSERT INTO plyr_index.list_records (record_uri, record_cid, owner_did, collection, rkey, list_type, name, record_created_at, deleted, commit_rev, indexed_at_us, cover_blob_cid)
        \\VALUES ('at://did:a/l/1', 'cid', 'did:a', 'l', '1', 'album', 'album', 'now', FALSE, 'r', 1, $1)
    , .{@as([]const u8, cover)});
    try f.delete("did:a", "4");
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    _ = try pool.exec("UPDATE plyr_index.list_records SET record_cid = NULL, list_type = NULL, name = NULL, record_created_at = NULL, cover_blob_cid = NULL, deleted = TRUE", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    try f.delete("did:b", "4");
    // and by someone's picture, which outlives all three
    _ = try pool.exec("INSERT INTO plyr_index.actor_identities (did, handle, display_name, avatar_url, refreshed_at_us, next_refresh_us) VALUES ('did:a', 'a.example', 'a', 'https://pds.example/xrpc/com.atproto.sync.getBlob?did=did:c&cid=" ++ cover ++ "', 0, 0)", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    _ = try pool.exec("UPDATE plyr_index.actor_identities SET avatar_url = NULL", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("images/" ++ cover));
    // behind someone's page
    _ = try pool.exec("INSERT INTO plyr_account.preferences VALUES ('did:a', '{\"backdrop\":{\"kind\":\"image\",\"image\":\"https://plyr-next-audio.x.workers.dev/images/" ++ cover ++ "?did=did:a\"}}')", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    _ = try pool.exec("DELETE FROM plyr_account.preferences", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("images/" ++ cover));
    // taken up as a picture again, then dropped, then the track is back
    _ = try pool.exec("UPDATE plyr_index.actor_identities SET avatar_url = 'https://media.plyr.fm/images/" ++ cover ++ "?did=did:c'", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));
    _ = try pool.exec("UPDATE plyr_index.actor_identities SET avatar_url = NULL", .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("images/" ++ cover));
    try f.publish("did:a", "4", "https://elsewhere.example/song", null);
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://media.plyr.fm/images/" ++ cover ++ "?did=did:a' WHERE record_uri = 'at://did:a/c/4'", .{});
    // a closed cover doesn't hold up the song
    try std.testing.expect(!try f.hidden("at://did:a/c/4"));
    try f.sweep();
    try std.testing.expect(fake.serves("images/" ++ cover));

    // an address elsewhere is not plyr.fm's to close
    const asked = fake.asked;
    try f.publish("did:b", "2", "https://elsewhere.example/audio/" ++ cid_a, null);
    try f.delete("did:b", "2");
    try f.sweep();
    try std.testing.expectEqual(asked, fake.asked);

    // deleting. everything is over, except the first plyr.fm's file and a paused account's
    try f.account("did:paused", true);
    const kept = "media/" ++ @as([64]u8, @splat('1')) ++ "/01234567-89ab-cdef-0123-456789abcdef";
    try f.publish("did:paused", "1", "https://media.plyr.fm/" ++ kept, null);
    try f.account("did:paused", false);
    for ([_][]const u8{ "did:a", "did:b", "did:away" }) |did|
        _ = try pool.exec("UPDATE plyr_index.track_records SET record_cid = NULL, title = NULL, artist_name = NULL, file_type = NULL, record_created_at = NULL, audio_url = NULL, image_url = NULL, audio_blob_cid = NULL, audio_blob_media_type = NULL, audio_blob_size = NULL, support_gate_type = NULL, audio_space = NULL, deleted = TRUE WHERE owner_did = $1", .{did});
    try f.sweep();
    try std.testing.expect(!fake.serves(kept));
    // the 30 days begin when nothing needs a file, not before
    try std.testing.expectEqual(@as(usize, 0), try f.expire(100));
    try std.testing.expectEqual(@as(usize, 0), try f.expire(keep_days - 1));
    // one is public again a day early, and private again: it gets its 30 days back
    try f.publish("did:a", "1", null, cid_a);
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    try f.delete("did:a", "1");
    try f.sweep();
    // another server deletes at the same time, and the first answer gets lost
    fake.deaf = true;
    try std.testing.expectEqual(@as(usize, 0), try f.expire(1));
    fake.deaf = false;
    try std.testing.expect(try f.expire(0) >= 3); // cid_b, the cover, the returned account's upload
    try std.testing.expectEqual(@as(usize, 0), try f.expire(0));
    try std.testing.expectEqual(@as(usize, 1), try f.expire(keep_days)); // cid_a
    try std.testing.expectEqual(@as(usize, 0), try f.expire(400));
    var left = (try pool.row("SELECT string_agg(file_key, ' ' ORDER BY file_key COLLATE \"C\") FROM plyr_catalog.closed_files WHERE deleted_at IS NULL", .{})).?;
    // nor does anything the 30 days weren't promised for: the first plyr.fm's pictures, an atlas sheet
    try std.testing.expectEqualStrings(sheets[0] ++ " " ++ kept ++ " old-images/album01 old-images/face01 old-images/song01 " ++ old, try left.get([]const u8, 0));
    try left.deinit();

    // public again after that: served, once the mirror has copied it again
    try f.publish("did:a", "1", null, cid_a);
    _ = try pool.exec("INSERT INTO plyr_index.track_delivery_origins VALUES ('at://did:a/c/1', 'r2', 'cid', 'https://x', 'audio/mpeg', '" ++ cid_a ++ "', 'verified_blob_cid', 1)", .{});
    try f.sweep();
    try std.testing.expect(fake.serves("audio/" ++ cid_a));
    var again = (try pool.row("SELECT count(*) FROM plyr_index.track_delivery_origins", .{})).?;
    try std.testing.expectEqual(@as(i64, 0), try again.get(i64, 0));
    try again.deinit();

    // deleted for good is deleted, whatever it held; nothing closed before the start date goes
    _ = try pool.exec("UPDATE plyr_index.account_availability SET unavailable_reason = 'deleted' WHERE repo_did = 'did:paused'", .{});
    try std.testing.expectEqual(@as(usize, 0), try f.expire(0));
    {
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        const later = f.now_us + 40 * std.time.us_per_day;
        try std.testing.expectEqual(@as(usize, 0), (try f.store.expired(arena.allocator(), "2999-01-01", later, 20)).len);
        try std.testing.expect(!try f.store.delete(kept, "2999-01-01", later, fake.audio()));
        // named by a public track between the list and the delete
        try std.testing.expectEqual(@as(usize, 1), (try f.store.expired(arena.allocator(), "2000-01-01", later, 20)).len);
        try f.publish("did:b", "9", "https://media.plyr.fm/" ++ kept, null);
        try std.testing.expect(!try f.store.delete(kept, "2000-01-01", later, fake.audio()));
    }
    try f.sweep();
    try std.testing.expect(fake.serves(kept));

    // audio a public track had before is one of its versions: closed, and kept until the track goes
    try f.publish("did:b", "9", null, "b" ++ @as([58]u8, @splat('e')));
    _ = try pool.exec(day_later, .{});
    try f.sweep();
    try std.testing.expect(!fake.serves(kept));
    // the account it was first under is deleted, which is no reason either
    for ([_]i64{ 0, keep_days, 400 }) |days| _ = try f.expire(days);
    try std.testing.expect(!try deleted(pool, kept));
    try f.delete("did:b", "9");
    try f.sweep();
    _ = try f.expire(0);
    _ = try f.expire(keep_days - 1);
    try std.testing.expect(!try deleted(pool, kept));
    _ = try f.expire(1);
    try std.testing.expect(try deleted(pool, kept));

    // a version past its artist's room goes a day after, with the original beside it, and with no date for the 30 days
    const roomy = "media/" ++ @as([64]u8, @splat('3')) ++ "/01234567-89ab-cdef-0123-456789abcdef";
    const beside = "b" ++ @as([58]u8, @splat('m'));
    try f.publish("did:b", "10", "https://media.plyr.fm/" ++ roomy, beside);
    try f.publish("did:b", "10", null, "b" ++ @as([58]u8, @splat('n')));
    try f.publish("did:a", "10", null, beside);
    _ = try pool.exec(day_later, .{});
    try f.sweep();
    try std.testing.expect(!fake.serves(roomy) and fake.serves("audio/" ++ beside));
    try std.testing.expectEqual(@as(usize, 0), try f.past(null, 400)); // not dropped
    _ = try pool.exec("UPDATE plyr_catalog.track_versions SET dropped_at = to_timestamp($1::bigint / 1000000.0), replaced_at = to_timestamp(0) WHERE file_key = $2", .{ f.now_us, @as([]const u8, roomy) });
    try std.testing.expectEqual(@as(usize, 0), try f.past(null, 0));
    try std.testing.expectEqual(@as(usize, 1), try f.past(null, 1));
    try std.testing.expect(try deleted(pool, roomy));
    // the original plays in another artist's track, then is one of its versions, which isn't past anything
    try f.publish("did:a", "10", null, cid_a);
    _ = try pool.exec(day_later, .{});
    try f.sweep();
    try std.testing.expect(!fake.serves("audio/" ++ beside));
    try std.testing.expectEqual(@as(usize, 0), try f.past(null, 1));
    _ = try pool.exec("UPDATE plyr_catalog.track_versions SET dropped_at = to_timestamp(2), replaced_at = to_timestamp(1) WHERE replaced_at IS NOT NULL AND blob_cid = $1", .{@as([]const u8, beside)});
    // replaced again after it was dropped: kept
    _ = try pool.exec("UPDATE plyr_catalog.track_versions SET replaced_at = to_timestamp(3) WHERE record_uri = 'at://did:a/c/10' AND blob_cid = $1", .{@as([]const u8, beside)});
    try std.testing.expectEqual(@as(usize, 0), try f.past(null, 1));
    _ = try pool.exec("UPDATE plyr_catalog.track_versions SET replaced_at = to_timestamp(1) WHERE record_uri = 'at://did:a/c/10' AND blob_cid = $1", .{@as([]const u8, beside)});
    try std.testing.expectEqual(@as(usize, 1), try f.past(null, 0));
    try std.testing.expect(try deleted(pool, "audio/" ++ beside));

    // from here on, a file counts for the account it is known to be from
    _ = try pool.exec("ALTER TABLE plyr_catalog.track_files ALTER COLUMN proven SET DEFAULT FALSE", .{});
    _ = try pool.exec("ALTER TABLE plyr_catalog.cover_files ALTER COLUMN proven SET DEFAULT FALSE", .{});
    const song = "b" ++ @as([58]u8, @splat('f'));
    const art = "bafkrei" ++ @as([52]u8, @splat('g'));
    try f.account("did:eve", true);
    try f.publish("did:a", "own", null, song);
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://media.plyr.fm/images/" ++ art ++ "' WHERE record_uri = 'at://did:a/c/own'", .{});
    try f.sweep();
    try std.testing.expect(fake.open("audio/" ++ song) and fake.open("images/" ++ art));
    // someone else names both, in a record, behind their page, and as their picture
    try f.publish("did:eve", "1", null, song);
    _ = try pool.exec("UPDATE plyr_index.track_records SET image_url = 'https://media.plyr.fm/images/" ++ art ++ "' WHERE record_uri = 'at://did:eve/c/1'", .{});
    _ = try pool.exec("INSERT INTO plyr_account.preferences VALUES ('did:eve', '{\"backdrop\":{\"kind\":\"image\",\"image\":\"https://media.plyr.fm/images/" ++ art ++ "\"}}')", .{});
    // it goes private: both close, and naming them again opens nothing
    try f.delete("did:a", "own");
    try f.sweep();
    try std.testing.expect(!fake.open("audio/" ++ song) and !fake.open("images/" ++ art));
    try f.publish("did:eve", "2", "https://media.plyr.fm/audio/" ++ song, null);
    try f.sweep();
    try std.testing.expect(!fake.open("audio/" ++ song));
    // nor an upload under someone else's name, nor one of the first plyr.fm's nobody public has
    try f.publish("did:eve", "3", "https://media.plyr.fm/" ++ media, null);
    try f.publish("did:eve", "4", "https://audio.plyr.fm/audio/fedcba9876543210.mp3", null);
    try f.sweep();
    try std.testing.expect(!fake.open(media) and !fake.open("old/fedcba9876543210.mp3"));
    {
        var arena = std.heap.ArenaAllocator.init(allocator);
        defer arena.deinit();
        // their server is asked about the two it can say something about, and says no
        const claims = try f.store.unproven(arena.allocator(), 20);
        try std.testing.expectEqual(@as(usize, 2), claims.len);
        for (claims) |claim| {
            try std.testing.expectEqualStrings("did:eve", claim.owner_did);
            try f.store.answered(claim, false);
        }
        try std.testing.expectEqual(@as(usize, 0), (try f.store.unproven(arena.allocator(), 20)).len);
        try f.sweep();
        try std.testing.expect(!fake.open("audio/" ++ song));
        // asked again later, it has the song: that is a copy of their own
        _ = try pool.exec("UPDATE plyr_catalog.track_files SET asked_at = asked_at - interval '2 minutes', named_at = named_at - interval '2 minutes'", .{});
        const again_claims = try f.store.unproven(arena.allocator(), 20);
        try std.testing.expectEqual(@as(usize, 1), again_claims.len);
        try f.store.answered(again_claims[0], true);
    }
    try f.sweep();
    try std.testing.expect(fake.open("audio/" ++ song) and !fake.open("images/" ++ art));
    // the same account's next record needn't be asked about, and an upload under its own name neither
    try f.publish("did:eve", "5", null, song);
    try f.publish("did:eve", "6", "https://media.plyr.fm/" ++ eves, null);
    try f.sweep();
    try std.testing.expect(fake.open(eves));
    var waiting_still = (try pool.row("SELECT count(*) FROM plyr_catalog.track_files WHERE NOT proven AND record_uri IN ('at://did:eve/c/5', 'at://did:eve/c/6')", .{})).?;
    try std.testing.expectEqual(@as(i64, 0), try waiting_still.get(i64, 0));
    try waiting_still.deinit();

    // a song still at one of the first buckets' addresses plays from ours, so it is served there
    try f.publish("did:a", "first", "https://pub-841ec0f5a7854eaab01292d44aca4820.r2.dev/audio/00112233445566ff.m4a", null);
    try f.sweep();
    try std.testing.expect(!fake.open("old/00112233445566ff.m4a"));
    _ = try pool.exec(@embedFile("migration_0098_first_buckets"), .{});
    try f.sweep();
    try std.testing.expect(fake.open("old/00112233445566ff.m4a"));
    try f.delete("did:a", "first");
    try f.sweep();
    try std.testing.expect(!fake.open("old/00112233445566ff.m4a"));
}

fn deleted(pool: *pg.Pool, file: []const u8) !bool {
    var row = (try pool.row("SELECT deleted_at IS NOT NULL FROM plyr_catalog.closed_files WHERE file_key = $1", .{file})).?;
    defer row.deinit() catch {};
    return row.get(bool, 0);
}
