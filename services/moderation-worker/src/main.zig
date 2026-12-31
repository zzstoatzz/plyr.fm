const std = @import("std");
const r = @import("runtime.zig");
pub const fixture = false;
const Job = struct { name: r.S, run: *const fn () anyerror!void };
const jobs = [_]Job{
    .{ .name = "scan", .run = @import("scan.zig").run },
    .{ .name = "decisions", .run = @import("herald.zig").decisions },
    .{ .name = "digest", .run = @import("digest.zig").run },
    .{ .name = "rules", .run = @import("rules.zig").run },
    .{ .name = "groups", .run = @import("groups.zig").notify },
    .{ .name = "queue", .run = @import("herald.zig").queue },
    .{ .name = "rules-daily", .run = @import("herald.zig").daily },
    .{ .name = "uploads", .run = @import("herald.zig").uploads },
};
extern fn waitpid(c_int, *c_int, c_int) c_int;
extern fn kill(c_int, c_int) c_int;

fn lock() !bool {
    return r.eq(try r.one("select pg_try_advisory_lock(hashtextextended('plyr-moderation-worker',0))", &.{}), "t");
}

fn hold(argv: []const r.S) !void {
    try r.open();
    defer r.close();
    while (!try lock()) {
        if (r.stopping()) return error.Stopping;
        _ = r.sleep(2);
    }
    const child = try std.process.spawn(r.io, .{ .argv = argv, .pgid = 0 });
    const pid = child.id.?;
    const end = r.now() + 1800;
    var status: c_int = 0;
    while (true) {
        const result = waitpid(pid, &status, 1);
        if (result == pid) {
            if (status != 0) return error.CommandFailed;
            return;
        }
        if (result < 0 or r.stopping() or r.now() >= end) break;
        r.exec("select 1", &.{}) catch break;
        _ = r.sleep(1);
    }
    _ = kill(-pid, 15);
    for (0..10) |_| {
        if (waitpid(pid, &status, 1) == pid) return error.CommandInterrupted;
        _ = r.sleep(1);
    }
    _ = kill(-pid, 9);
    _ = waitpid(pid, &status, 0);
    return error.CommandInterrupted;
}

fn heartbeat(failed: r.S, elapsed: i64) !void {
    const level: r.S = if (failed.len > 0) "error" else "info";
    std.debug.print("{s} moderation pass done ({d}s), failed: {s}\n", .{ level, elapsed, failed });
    const token = r.env("LOGFIRE_WRITE_TOKEN", "");
    if (token.len == 0) return;
    const service = .{ .attributes = .{.{ .key = "service.name", .value = .{ .stringValue = "plyr-moderation-worker" } }} };
    const record = .{
        .timeUnixNano = r.num(r.now() * 1000000000),
        .severityNumber = if (failed.len > 0) @as(u8, 17) else 9,
        .severityText = level,
        .body = .{ .stringValue = "moderation pass done" },
        .attributes = .{
            .{ .key = "failed", .value = .{ .stringValue = failed } },
            .{ .key = "seconds", .value = .{ .stringValue = r.num(elapsed) } },
        },
    };
    const body = r.json(.{ .resourceLogs = .{.{ .resource = service, .scopeLogs = .{.{ .logRecords = .{record} }} }} });
    r.deadline = r.now() + 10;
    _ = try (@import("http.zig").Request{
        .url = r.env("LOGFIRE_LOGS_URL", "https://logfire-us.pydantic.dev/v1/logs"),
        .headers = &.{r.fmt("Authorization: {s}", .{token})},
        .body = body,
        .timeout = 10,
    }).send();
}

fn pass(command: r.S) !void {
    try r.open();
    defer r.close();
    if (!try lock()) return error.LockBusy;
    if (r.dry) try r.exec("begin", &.{});
    var failures: std.ArrayList(r.S) = .empty;
    const started = r.now();
    var matched = false;
    for (jobs) |job| {
        if (!r.eq(command, "once") and !r.eq(command, "loop") and !r.eq(command, job.name)) continue;
        matched = true;
        if (r.stopping()) break;
        var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
        defer arena.deinit();
        const prev = r.a;
        r.a = arena.allocator();
        defer r.a = prev;
        r.deadline = r.now() + @as(i64, if (r.eq(job.name, "scan")) 900 else 300);
        const start = r.now();
        job.run() catch |err| {
            if (err == error.ConnectionLost or r.dry) return err;
            try failures.append(prev, job.name);
            std.debug.print("{s} failed: {s}\n", .{ job.name, @errorName(err) });
            continue;
        };
        std.debug.print("{s} finished in {d}s\n", .{ job.name, r.now() - start });
    }
    if (!matched) return error.UnknownJob;
    if (r.eq(command, "loop") and !r.stopping()) {
        heartbeat(r.join(", ", failures.items), r.now() - started) catch |err| std.debug.print("logfire: {s}\n", .{@errorName(err)});
    }
    if (failures.items.len > 0) return error.JobFailed;
}

pub fn main(init: std.process.Init) !void {
    r.io = init.io;
    const args = try init.minimal.args.toSlice(init.arena.allocator());
    r.signals();
    r.a = init.arena.allocator();
    if (args.len == 2 and r.eq(args[1], "smoke")) return @import("smoke.zig").run();
    if (args.len >= 4 and r.eq(args[1], "hold") and r.eq(args[2], "--")) return hold(args[3..]);
    if (args.len < 2 or args.len > 3) return error.ExpectedCommand;
    r.dry = args.len == 3 and r.eq(args[2], "--dry-run");
    const loop = r.eq(args[1], "loop");
    if (args.len == 3 and (!r.dry or loop)) return error.InvalidOption;
    if (loop) {
        _ = try r.need("ANTHROPIC_API_KEY");
        _ = try r.need("HERALD_HANDLE");
        _ = try r.need("HERALD_APP_PASSWORD");
    }
    while (!r.stopping()) {
        var arena = std.heap.ArenaAllocator.init(std.heap.page_allocator);
        defer arena.deinit();
        r.a = arena.allocator();
        var next = r.now() + 600;
        pass(args[1]) catch |err| {
            if (!loop) return err;
            if (err == error.LockBusy or err == error.Connect or err == error.ConnectionLost) next = r.now() + 5;
            std.debug.print("worker: {s}\n", .{@errorName(err)});
        };
        if (!loop) return;
        while (r.now() < next and !r.stopping()) _ = r.sleep(1);
    }
}
