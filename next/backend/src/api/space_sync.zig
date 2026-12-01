//! HTTP surface of the sync account's OAuth client (internal/space/sync_oauth.zig).
//!
//! - `GET /oauth/space-sync/client-metadata.json`: the client's metadata
//!   document; its URL is the `client_id`.
//! - `GET /oauth/space-sync/start`: begins the sign-in and redirects to the
//!   sync account's authorization server.
//! - `GET /oauth/space-sync/callback`: where that server sends the browser
//!   back; keeps the session when it is the sync account's and grants the
//!   space read scope.

const std = @import("std");
const pg = @import("pg");
const response = @import("response.zig");
const query = @import("../internal/http/query.zig");
const sync_oauth = @import("../internal/space/sync_oauth.zig");
const Exchange = @import("exchange.zig").Exchange;

const log = std.log.scoped(.space_sync_api);

pub fn metadata(request: *Exchange, allocator: std.mem.Allocator, config: sync_oauth.Config, cors: response.CorsPolicy, request_id: []const u8) !void {
    var public = cors;
    public.public = true;
    try response.jsonWithHeaders(request, .ok, try sync_oauth.metadataJson(allocator, config), request_id, public, &.{
        .{ .name = "cache-control", .value = "public, max-age=300" },
    });
}

pub fn start(request: *Exchange, allocator: std.mem.Allocator, io: std.Io, pool: *pg.Pool, config: sync_oauth.Config, request_id: []const u8) !void {
    const location = sync_oauth.begin(allocator, io, pool, config) catch |err| {
        log.err("could not begin the space sync sign-in: {}", .{err});
        return page(request, .bad_gateway, "plyr.fm couldn't reach the sign-in server. try again in a minute.", request_id);
    };
    try response.redirect(request, location, request_id);
}

pub fn callback(request: *Exchange, allocator: std.mem.Allocator, io: std.Io, pool: *pg.Pool, config: sync_oauth.Config, request_id: []const u8) !void {
    var code: ?[]const u8 = null;
    var state: ?[]const u8 = null;
    var iss: ?[]const u8 = null;
    var it = query.Iterator.init(allocator, request.target);
    while (it.next() catch null) |pair| {
        if (std.mem.eql(u8, pair.name, "code")) code = pair.value;
        if (std.mem.eql(u8, pair.name, "state")) state = pair.value;
        if (std.mem.eql(u8, pair.name, "iss")) iss = pair.value;
    }
    if (code == null or state == null) {
        return page(request, .bad_request, "the sign-in didn't finish, so nothing changed. start again from the link you were given.", request_id);
    }
    sync_oauth.finish(allocator, io, pool, config, code.?, state.?, iss) catch |err| {
        log.warn("space sync sign-in refused: {}", .{err});
        const message = switch (err) {
            error.WrongAccount => "that sign-in was for a different account. sign in as the plyr.fm space sync account instead.",
            error.ScopeNotGranted => "reading plyr.fm's private audio wasn't approved, so nothing changed. start again and approve it.",
            error.UnknownSignIn => "that sign-in expired or was already used. start again from the link you were given.",
            else => "the sign-in couldn't be finished, so nothing changed. try again in a minute.",
        };
        return page(request, .bad_request, message, request_id);
    };
    try page(request, .ok, "done. plyr.fm can read private audio for its catalog again. you can close this tab.", request_id);
}

fn page(request: *Exchange, status: std.http.Status, message: []const u8, request_id: []const u8) !void {
    try request.respond(message, .{
        .status = status,
        .extra_headers = &.{
            .{ .name = "content-type", .value = "text/plain; charset=utf-8" },
            .{ .name = "cache-control", .value = "no-store" },
            .{ .name = "x-request-id", .value = request_id },
            .{ .name = "x-content-type-options", .value = "nosniff" },
            .{ .name = "referrer-policy", .value = "no-referrer" },
        },
    });
}
