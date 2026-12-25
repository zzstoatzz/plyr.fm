//! The Subsonic API at `/rest/*`, for Subsonic-compatible audio apps.
//!
//! Signed out by design: any username and password are accepted and none is
//! checked or kept, because the surface only serves what an anonymous
//! listener may hear. Tracks in a space or behind a legacy gate never appear;
//! their access is decided between the listener and the artist's space, which
//! a Subsonic client cannot take part in. Scrobbles are acknowledged and not
//! counted, since nothing ties them to a listener.
//!
//! Every method answers GET or POST, with or without `.view`; unknown methods
//! get a failed envelope, not an HTTP error (clients treat a 404 as a broken
//! server).

const std = @import("std");
const Exchange = @import("exchange.zig").Exchange;
const router = @import("router.zig");
const response = @import("response.zig");
const entries = @import("subsonic_entries.zig");
const protocol = @import("../internal/subsonic/protocol.zig");
const params_module = @import("../internal/subsonic/params.zig");
const catalog = @import("../internal/application/subsonic_catalog.zig");
const get_playback = @import("../internal/application/get_playback.zig");
const track_id = @import("../internal/identity/track_id.zig");
const album_id = @import("../internal/identity/album_id.zig");
const playlist_id = @import("../internal/identity/playlist_id.zig");
const track = @import("../internal/domain/track.zig");
const verified_list = @import("../internal/domain/verified_list.zig");

const Child = protocol.Child;
const Element = protocol.Element;
const Params = params_module.Params;
const Allocator = std.mem.Allocator;

pub const prefix = "/rest/";
const server: protocol.Server = .{ .name = "plyr.fm", .version = "next" };
const max_size: usize = 500;
const max_body: usize = 64 * 1024;

const Method = enum {
    ping,
    getLicense,
    getMusicFolders,
    getOpenSubsonicExtensions,
    getUser,
    getGenres,
    getStarred,
    getStarred2,
    getScanStatus,
    getAlbumList,
    getAlbumList2,
    getAlbum,
    getArtists,
    getIndexes,
    getArtist,
    getSong,
    getRandomSongs,
    getPlaylists,
    getPlaylist,
    search2,
    search3,
    stream,
    download,
    getCoverArt,
    scrobble,
};

const Failure = protocol.Failure;
const Outcome = union(enum) {
    payload: []const Child,
    failure: Failure,
    redirect: []const u8,
};

const unavailable: Failure = .{ .code = .generic, .message = "plyr.fm couldn't read its catalog; try again shortly" };

/// The method name for a `/rest/<method>[.view]` path.
pub fn match(path: []const u8) ?[]const u8 {
    if (!std.mem.startsWith(u8, path, prefix)) return null;
    const name = path[prefix.len..];
    const bare = if (std.mem.endsWith(u8, name, ".view")) name[0 .. name.len - ".view".len] else name;
    if (bare.len == 0 or std.mem.findScalar(u8, bare, '/') != null) return null;
    return bare;
}

pub fn handle(request: *Exchange, allocator: Allocator, app: router.App, name: []const u8, request_id: []const u8) !void {
    if (request.method != .GET and request.method != .POST and request.method != .HEAD)
        return response.apiError(request, .method_not_allowed, request_id, publicCors(app.cors));
    const form = if (request.method == .POST and isForm(request.header("content-type")))
        request.readBody(max_body) catch return response.apiError(request, .invalid_request, request_id, publicCors(app.cors))
    else
        null;
    const params = try params_module.parse(allocator, request.target, form);
    const outcome: Outcome = if (std.meta.stringToEnum(Method, name)) |method|
        run(allocator, app, method, params, request_id) catch |err| switch (err) {
            error.OutOfMemory => return error.OutOfMemory,
            else => .{ .failure = unavailable },
        }
    else
        .{ .failure = .{ .code = .generic, .message = try allocator.print("{s} is not implemented", .{name}) } };
    try send(request, allocator, params, outcome, request_id);
}

/// Navidrome's sign-in, which Navidrome-first apps (Shelv) call to save a
/// server before using `/rest`. Answers for whatever username was given.
pub fn navidromeLogin(request: *Exchange, allocator: Allocator, request_id: []const u8) !void {
    if (request.method != .POST) return response.apiError(request, .method_not_allowed, request_id, .{ .allowed_origins = "", .public = true });
    const body = request.readBody(max_body) catch return response.apiError(request, .invalid_request, request_id, .{ .allowed_origins = "", .public = true });
    const parsed = std.json.parseFromSliceLeaky(struct { username: []const u8 = "plyr.fm" }, allocator, body, .{ .ignore_unknown_fields = true }) catch
        return response.apiError(request, .invalid_request, request_id, .{ .allowed_origins = "", .public = true });
    const reply = try std.json.Stringify.valueAlloc(allocator, .{ .id = parsed.username, .username = parsed.username, .name = parsed.username, .isAdmin = false }, .{});
    try response.json(request, .ok, reply, request_id, .{ .allowed_origins = "", .public = true });
}

fn isForm(content_type: ?[]const u8) bool {
    const value = content_type orelse return false;
    return std.ascii.startsWithIgnoreCase(value, "application/x-www-form-urlencoded");
}

fn publicCors(cors: response.CorsPolicy) response.CorsPolicy {
    var public = cors;
    public.public = true;
    return public;
}

fn send(request: *Exchange, allocator: Allocator, params: Params, outcome: Outcome, request_id: []const u8) !void {
    const fmt = protocol.format(params.get("f"));
    const callback = params.get("callback");
    const rendered = switch (outcome) {
        .redirect => |location| return response.redirectWithHeaders(request, location, request_id, &.{
            .{ .name = "access-control-allow-origin", .value = "*" },
        }),
        .payload => |children| try protocol.ok(allocator, server, fmt, callback, children),
        .failure => |failure| try protocol.failed(allocator, server, fmt, callback, failure),
    };
    try request.respond(rendered.body, .{ .extra_headers = &.{
        .{ .name = "content-type", .value = rendered.content_type },
        .{ .name = "x-request-id", .value = request_id },
        .{ .name = "x-content-type-options", .value = "nosniff" },
        .{ .name = "access-control-allow-origin", .value = "*" },
        .{ .name = "cache-control", .value = "no-store" },
    } });
}

fn collections(app: router.App) catalog.Collections {
    return .{ .track = app.track_collection, .list = app.list_collection, .profile = app.profile_collection };
}

fn one(allocator: Allocator, name: []const u8, element: Element) ![]const Child {
    const items = try allocator.dupe(Element, &.{element});
    return allocator.dupe(Child, &.{.{ .name = name, .items = items }});
}

fn wrapList(allocator: Allocator, outer: []const u8, inner: []const u8, items: []const Element) ![]const Child {
    const children = try allocator.dupe(Child, &.{.{ .name = inner, .items = items, .list = true }});
    return one(allocator, outer, .{ .children = children });
}

fn notFound(what: []const u8) Outcome {
    return .{ .failure = .{ .code = .not_found, .message = what } };
}

fn run(allocator: Allocator, app: router.App, method: Method, params: Params, request_id: []const u8) !Outcome {
    const cols = collections(app);
    switch (method) {
        .ping, .scrobble => return .{ .payload = &.{} },
        .getLicense => return .{ .payload = try one(allocator, "license", .{ .attrs = &.{.{ .name = "valid", .value = .{ .boolean = true } }} }) },
        .getMusicFolders => return .{ .payload = try wrapList(allocator, "musicFolders", "musicFolder", &.{.{ .attrs = &.{
            .{ .name = "id", .value = .{ .int = 1 } },
            .{ .name = "name", .value = .{ .string = "plyr.fm" } },
        } }}) },
        .getOpenSubsonicExtensions => return .{ .payload = &.{.{ .name = "openSubsonicExtensions", .items = &.{}, .list = true }} },
        .getScanStatus => return .{ .payload = try one(allocator, "scanStatus", .{ .attrs = &.{.{ .name = "scanning", .value = .{ .boolean = false } }} }) },
        .getGenres => return .{ .payload = try wrapList(allocator, "genres", "genre", &.{}) },
        .getStarred => return .{ .payload = try one(allocator, "starred", .{}) },
        .getStarred2 => return .{ .payload = try one(allocator, "starred2", .{}) },
        .getUser => return .{ .payload = try one(allocator, "user", .{ .attrs = try allocator.dupe(protocol.Attr, &.{
            .{ .name = "username", .value = .{ .string = params.text("username") orelse params.text("u") orelse "plyr.fm" } },
            .{ .name = "scrobblingEnabled", .value = .{ .boolean = false } },
            .{ .name = "adminRole", .value = .{ .boolean = false } },
            .{ .name = "settingsRole", .value = .{ .boolean = false } },
            .{ .name = "downloadRole", .value = .{ .boolean = true } },
            .{ .name = "uploadRole", .value = .{ .boolean = false } },
            .{ .name = "playlistRole", .value = .{ .boolean = false } },
            .{ .name = "coverArtRole", .value = .{ .boolean = true } },
            .{ .name = "commentRole", .value = .{ .boolean = false } },
            .{ .name = "podcastRole", .value = .{ .boolean = false } },
            .{ .name = "streamRole", .value = .{ .boolean = true } },
            .{ .name = "jukeboxRole", .value = .{ .boolean = false } },
            .{ .name = "shareRole", .value = .{ .boolean = false } },
        }) }) },
        .getAlbumList, .getAlbumList2 => {
            const name = if (method == .getAlbumList) "albumList" else "albumList2";
            const store = app.verified_list_store orelse return .{ .failure = unavailable };
            const size = params.count("size", 10, max_size);
            const offset = params.count("offset", 0, catalog.max_window);
            const kind = params.text("type") orelse "newest";
            if (std.mem.eql(u8, kind, "starred") or std.mem.eql(u8, kind, "byGenre") or std.mem.eql(u8, kind, "byYear"))
                return .{ .payload = try wrapList(allocator, name, "album", &.{}) };
            if (std.mem.eql(u8, kind, "random")) {
                if (offset > 0) return .{ .payload = try wrapList(allocator, name, "album", &.{}) };
                const pool = try allocator.dupe(verified_list.Summary, try catalog.lists(allocator, store, cols, .album, null, 0, max_size));
                shuffle(verified_list.Summary, pool, request_id);
                return .{ .payload = try wrapList(allocator, name, "album", try entries.albums(allocator, pool[0..@min(size, pool.len)])) };
            }
            const page = try catalog.lists(allocator, store, cols, .album, null, offset, size);
            return .{ .payload = try wrapList(allocator, name, "album", try entries.albums(allocator, page)) };
        },
        .getAlbum, .getPlaylist => {
            const store = app.verified_list_store orelse return .{ .failure = unavailable };
            const kind: verified_list.Kind = if (method == .getAlbum) .album else .playlist;
            const what = if (kind == .album) "album not found" else "playlist not found";
            const id = params.text("id") orelse return missing("id");
            const storage = try allocator.alloc(u8, album_id.decodedLength(id));
            const uri = (if (kind == .album) album_id.decode(storage, id) else playlist_id.decode(storage, id)) catch return notFound(what);
            const found = try catalog.list(allocator, store, cols, kind, uri) orelse return notFound(what);
            if (kind == .album) {
                var element = try entries.album(allocator, found.detail, found.tracks);
                element.children = try allocator.dupe(Child, &.{.{ .name = "song", .items = try entries.songs(allocator, found.tracks, id), .list = true }});
                return .{ .payload = try one(allocator, "album", element) };
            }
            var element = try entries.playlist(allocator, found.detail, found.tracks);
            element.children = try allocator.dupe(Child, &.{.{ .name = "entry", .items = try entries.songs(allocator, found.tracks, null), .list = true }});
            return .{ .payload = try one(allocator, "playlist", element) };
        },
        .getArtists, .getIndexes => {
            const store = app.verified_list_store orelse return .{ .failure = unavailable };
            const groups = try entries.index(allocator, try catalog.artists(allocator, store, cols));
            const children = try allocator.dupe(Child, &.{.{ .name = "index", .items = groups, .list = true }});
            const attrs = try allocator.dupe(protocol.Attr, if (method == .getArtists)
                &.{.{ .name = "ignoredArticles", .value = .{ .string = "" } }}
            else
                &.{ .{ .name = "ignoredArticles", .value = .{ .string = "" } }, .{ .name = "lastModified", .value = .{ .int = 0 } } });
            return .{ .payload = try one(allocator, if (method == .getArtists) "artists" else "indexes", .{ .attrs = attrs, .children = children }) };
        },
        .getArtist => {
            const store = app.verified_list_store orelse return .{ .failure = unavailable };
            const did = params.text("id") orelse return missing("id");
            if (!std.mem.startsWith(u8, did, "did:")) return notFound("artist not found");
            const owned = try catalog.lists(allocator, store, cols, .album, did, 0, max_size);
            const profile = if (app.artist_store) |artists| try artists.get(allocator, .{ .did = did }) else null;
            if (owned.len == 0 and profile == null) return notFound("artist not found");
            var element = try entries.artist(allocator, .{
                .did = did,
                .name = if (profile) |p| (if (p.display_name.len > 0) p.display_name else p.handle) else if (owned.len > 0 and owned[0].owner.profile != null) owned[0].owner.profile.?.display_name else did,
                .album_count = owned.len,
                .avatar_url = if (profile) |p| p.avatar_url else null,
            });
            element.children = try allocator.dupe(Child, &.{.{ .name = "album", .items = try entries.albums(allocator, owned), .list = true }});
            return .{ .payload = try one(allocator, "artist", element) };
        },
        .getSong => {
            const value = (try listenableTrack(allocator, app, params.text("id") orelse return missing("id"))) orelse return notFound("song not found");
            return .{ .payload = try one(allocator, "song", try entries.song(allocator, value, null)) };
        },
        .getRandomSongs => {
            const store = app.track_store orelse return .{ .failure = unavailable };
            const size = params.count("size", 10, max_size);
            const pool = try allocator.dupe(track.Track, try catalog.tracks(allocator, store, cols.track, 0, max_size));
            shuffle(track.Track, pool, request_id);
            return .{ .payload = try wrapList(allocator, "randomSongs", "song", try entries.songs(allocator, pool[0..@min(size, pool.len)], null)) };
        },
        .getPlaylists => {
            const store = app.verified_list_store orelse return .{ .failure = unavailable };
            const owner = try ownerDid(allocator, app, params.text("username") orelse params.text("u")) orelse
                return .{ .payload = try wrapList(allocator, "playlists", "playlist", &.{}) };
            const owned = try catalog.lists(allocator, store, cols, .playlist, owner, 0, max_size);
            const items = try allocator.alloc(Element, owned.len);
            for (owned, items) |summary, *element| element.* = try entries.playlist(allocator, summary, null);
            return .{ .payload = try wrapList(allocator, "playlists", "playlist", items) };
        },
        .search2, .search3 => return searchOutcome(allocator, app, method, params),
        .stream, .download => {
            const id = params.text("id") orelse return missing("id");
            const value = (try listenableTrack(allocator, app, id)) orelse
                return .{ .failure = .{ .code = .not_found, .message = "song not found, or it plays only on plyr.fm" } };
            if (method == .download and !catalog.downloadable(value))
                return .{ .failure = .{ .code = .not_authorized, .message = "the artist hasn't opened downloads for this track" } };
            return switch (get_playback.execute(allocator, app.playback_store, app.track_collection, value.id)) {
                .found => |playback| switch (playback.availability.status) {
                    .available => .{ .redirect = playback.availability.delivery.?.url },
                    .preparing => .{ .failure = .{ .code = .generic, .message = "this track's audio is still being prepared; try again shortly" } },
                    .gated => .{ .failure = .{ .code = .not_authorized, .message = "this track plays only on plyr.fm" } },
                    .unavailable => notFound("this track's audio is unavailable"),
                    .damaged => notFound("this track's file is damaged"),
                },
                .invalid_id, .not_found => notFound("song not found"),
                .internal_error, .unavailable => .{ .failure = unavailable },
            };
        },
        .getCoverArt => return coverArt(allocator, app, params.text("id") orelse return missing("id")),
    }
}

fn missing(name: []const u8) Outcome {
    return .{ .failure = .{ .code = .missing_parameter, .message = if (std.mem.eql(u8, name, "id")) "required parameter is missing: id" else "required parameter is missing" } };
}

fn shuffle(comptime T: type, items: []T, request_id: []const u8) void {
    var prng = std.Random.DefaultPrng.init(std.hash.Wyhash.hash(0, request_id));
    prng.random().shuffle(T, items);
}

fn listenableTrack(allocator: Allocator, app: router.App, id: []const u8) !?track.Track {
    const store = app.track_store orelse return error.IndexUnavailable;
    if (!std.mem.startsWith(u8, id, track_id.prefix)) return null;
    const storage = try allocator.alloc(u8, track_id.decodedLength(id));
    const uri = track_id.decode(storage, id) catch return null;
    const value = try store.getByUri(allocator, uri) orelse return null;
    if (!std.mem.eql(u8, value.record.collection, app.track_collection)) return null;
    return if (catalog.listenable(value)) value else null;
}

/// A username names its owner by DID, or by handle when plyr.fm knows it.
fn ownerDid(allocator: Allocator, app: router.App, username: ?[]const u8) !?[]const u8 {
    const name = username orelse return null;
    if (std.mem.startsWith(u8, name, "did:")) return name;
    const artists = app.artist_store orelse return null;
    const found = try artists.get(allocator, .{ .handle = name }) orelse return null;
    return found.did;
}

fn searchOutcome(allocator: Allocator, app: router.App, method: Method, params: Params) !Outcome {
    const name = if (method == .search2) "searchResult2" else "searchResult3";
    const songs: catalog.Window = .{ .offset = params.count("songOffset", 0, catalog.max_window), .size = params.count("songCount", 20, max_size) };
    const albums: catalog.Window = .{ .offset = params.count("albumOffset", 0, catalog.max_window), .size = params.count("albumCount", 20, max_size) };
    const artists: catalog.Window = .{ .offset = params.count("artistOffset", 0, catalog.max_window), .size = params.count("artistCount", 20, max_size) };
    // `query=""` (or empty) is how offline clients ask for the whole library
    const text = std.mem.trim(u8, std.mem.trim(u8, params.get("query") orelse "", " \t"), "\"");
    var song_items: []const Element = &.{};
    var album_items: []const Element = &.{};
    var artist_items: []const Element = &.{};
    if (text.len == 0) {
        const lists = app.verified_list_store orelse return .{ .failure = unavailable };
        if (songs.size > 0) {
            const store = app.track_store orelse return .{ .failure = unavailable };
            song_items = try entries.songs(allocator, try catalog.tracks(allocator, store, app.track_collection, songs.offset, songs.size), null);
        }
        if (albums.size > 0) album_items = try entries.albums(allocator, try catalog.lists(allocator, lists, collections(app), .album, null, albums.offset, albums.size));
        if (artists.size > 0 and artists.offset == 0) {
            const all = try catalog.artists(allocator, lists, collections(app));
            const items = try allocator.alloc(Element, @min(all.len, artists.size));
            for (all[0..items.len], items) |entry, *element| element.* = try entries.artist(allocator, entry);
            artist_items = items;
        }
    } else {
        const search_store = app.search_store orelse return .{ .failure = unavailable };
        const track_store = app.track_store orelse return .{ .failure = unavailable };
        const found = try catalog.find(allocator, search_store, track_store, collections(app), text, songs, albums, artists);
        song_items = try entries.songs(allocator, found.tracks, null);
        const album_list = try allocator.alloc(Element, found.albums.len);
        for (found.albums, album_list) |hit, *element| element.* = try entries.searchAlbum(allocator, hit);
        album_items = album_list;
        const artist_list = try allocator.alloc(Element, found.artists.len);
        for (found.artists, artist_list) |hit, *element| element.* = try entries.searchArtist(allocator, hit);
        artist_items = artist_list;
    }
    const children = try allocator.dupe(Child, &.{
        .{ .name = "artist", .items = artist_items, .list = true },
        .{ .name = "album", .items = album_items, .list = true },
        .{ .name = "song", .items = song_items, .list = true },
    });
    return .{ .payload = try one(allocator, name, .{ .children = children }) };
}

fn coverArt(allocator: Allocator, app: router.App, id: []const u8) !Outcome {
    const art = notFound("cover art not found");
    if (std.mem.startsWith(u8, id, track_id.prefix)) {
        const value = (try listenableTrack(allocator, app, id)) orelse return art;
        const artwork = value.media.artwork orelse return art;
        return .{ .redirect = artwork.url };
    }
    if (std.mem.startsWith(u8, id, album_id.prefix) or std.mem.startsWith(u8, id, playlist_id.prefix)) {
        const store = app.verified_list_store orelse return .{ .failure = unavailable };
        const album = std.mem.startsWith(u8, id, album_id.prefix);
        const storage = try allocator.alloc(u8, album_id.decodedLength(id));
        const uri = (if (album) album_id.decode(storage, id) else playlist_id.decode(storage, id)) catch return art;
        const found = try catalog.list(allocator, store, collections(app), if (album) .album else .playlist, uri) orelse return art;
        const artwork = found.detail.media.artwork orelse return art;
        return .{ .redirect = artwork.url };
    }
    if (std.mem.startsWith(u8, id, "did:")) {
        const artists = app.artist_store orelse return .{ .failure = unavailable };
        const found = try artists.get(allocator, .{ .did = id }) orelse return art;
        return .{ .redirect = found.avatar_url orelse return art };
    }
    return art;
}

const testing = std.testing;

test {
    _ = entries;
    _ = protocol;
    _ = params_module;
    _ = catalog;
    _ = @import("subsonic_test.zig");
}

test "rest paths name their method with or without .view" {
    try testing.expectEqualStrings("ping", match("/rest/ping.view").?);
    try testing.expectEqualStrings("getAlbumList2", match("/rest/getAlbumList2").?);
    try testing.expect(match("/rest/") == null);
    try testing.expect(match("/rest/a/b") == null);
    try testing.expect(match("/xrpc/ping") == null);
}
