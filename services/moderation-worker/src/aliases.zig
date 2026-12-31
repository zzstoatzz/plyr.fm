const std = @import("std");
const r = @import("runtime.zig");
const e = @import("evidence.zig");
const Request = @import("http.zig").Request;
const S = r.S;
const fmt = r.fmt;
const eq = r.eq;
const str = r.str;
extern fn usleep(c_uint) c_int;
const mb = "https://musicbrainz.org";
pub const Link = struct { sure: bool, evidence: S };
pub const Lookup = struct {
    answers: std.StringHashMapUnmanaged(r.J) = .empty,
    names: std.StringHashMapUnmanaged(void) = .empty,
    down: bool = false,
    allocator: std.mem.Allocator,
    pub fn fetch(self: *Lookup, path: S) !r.J {
        if (self.answers.get(path)) |cached| return cached;
        if (self.down) return error.Deferred;
        const prev = r.a;
        r.a = self.allocator;
        defer r.a = prev;
        const req = Request{ .url = fmt(mb ++ "/ws/2/{s}&fmt=json", .{path}), .timeout = 20 };
        for (0..5) |i| {
            if (!@import("root").fixture) {
                _ = r.sleep(@as(c_uint, 1) << @intCast(i));
                _ = usleep(100000);
            }
            const response = req.json() catch |err| switch (err) {
                error.Unavailable, error.Transport => continue,
                else => return err,
            };
            try self.answers.put(r.a, try r.a.dupe(u8, path), response);
            return response;
        }
        self.down = true;
        return error.Deferred;
    }
    fn entry(self: *Lookup, artist: r.J) !r.J {
        return self.fetch(fmt("artist/{s}?inc=artist-rels%20url-rels", .{r.encode(try r.required(artist, "id"))}));
    }
    pub fn lookup(self: *Lookup, name: S, owner: S, credits: []const S) !?Link {
        const key = try std.ascii.allocLowerString(self.allocator, name);
        if (!self.names.contains(key) and self.names.count() >= 15) return error.Deferred;
        try self.names.put(self.allocator, key, {});
        const phrase = r.replace(r.replace(name, "\\", " "), "\"", " ");
        const result = try self.fetch(fmt("artist?query=artist%3A%22{s}%22&limit=25", .{r.encode(phrase)}));
        var same: std.ArrayList(r.J) = .empty;
        const slug = e.slug(name);
        for (try r.array(result, "artists")) |artist| {
            if (slug.len > 0 and eq(e.slug(str(artist, "name")), slug)) try same.append(r.a, artist);
        }
        var maybe: ?Link = null;
        for (same.items[0..@min(3, same.items.len)]) |artist| {
            const project = try self.entry(artist);
            var people: std.ArrayList(r.J) = .empty;
            try people.append(r.a, project);
            for (r.items(r.get(project, "relations"))) |rel| {
                if (!r.yes(rel, "ended") and eq(str(rel, "type"), "is person") and people.items.len < 4) try people.append(r.a, r.get(rel, "artist"));
            }
            for (people.items, 0..) |person, i| {
                const listing = if (i == 0) project else try self.entry(person);
                const id = try r.required(artist, "id");
                const claim = fmt("MusicBrainz lists {s}{s} (" ++ mb ++ "/artist/{s})", .{
                    name,
                    if (i == 0) "" else fmt(" as a project of {s}", .{str(person, "name")}),
                    id,
                });
                for (r.items(r.get(listing, "relations"))) |rel| {
                    const page = str(r.get(rel, "url"), "resource");
                    if (r.yes(rel, "ended") or !namesAccount(page, credits[1], owner)) continue;
                    const found = fmt("{s} with {s}, this account", .{ claim, page });
                    if (same.items.len > 1) return .{
                        .sure = false,
                        .evidence = fmt("{s}, but {d} artists there share that name", .{ found, same.items.len }),
                    };
                    const pop = try (Request{
                        .url = "https://api.listenbrainz.org/1/popularity/artist",
                        .body = r.json(.{ .artist_mbids = .{id} }),
                    }).json();
                    if (pop != .array) return error.InvalidPopularity;
                    var listeners: i64 = 0;
                    for (r.items(pop)) |row| {
                        const count = r.get(row, "total_user_count");
                        if (count == .integer) listeners = @max(listeners, count.integer);
                    }
                    if (listeners >= 1000) return .{
                        .sure = false,
                        .evidence = fmt("{s}, but {d} people listen to {s} and anyone can edit it", .{ found, listeners, name }),
                    };
                    return .{ .sure = true, .evidence = found };
                }
                if (i > 0 and maybe == null and e.own(str(person, "name"), credits)) maybe = .{
                    .sure = false,
                    .evidence = fmt("{s}, but nothing there names this account", .{claim}),
                };
            }
        }
        return maybe;
    }
};

fn namesAccount(url: S, handle: S, owner: S) bool {
    const uri = std.Uri.parse(url) catch return false;
    const host = (uri.host orelse return false).toRawMaybeAlloc(r.a) catch return false;
    const domain = if (r.starts(host, "www.")) host[4..] else host;
    const known = handle.len > 0 and !eq(handle, "handle.invalid");
    if (!std.ascii.eqlIgnoreCase(domain, "bsky.app")) return known and std.ascii.eqlIgnoreCase(domain, handle);
    var parts = std.mem.tokenizeScalar(u8, uri.path.toRawMaybeAlloc(r.a) catch return false, '/');
    if (!eq(parts.next() orelse return false, "profile")) return false;
    const id = parts.next() orelse return false;
    return eq(id, owner) or (known and std.ascii.eqlIgnoreCase(id, handle));
}
