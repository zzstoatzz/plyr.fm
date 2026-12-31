// No queue work, posts, messages, or cursor changes. Uses synthetic inputs
// for one fingerprint request and one call to each configured Claude model.
const std = @import("std");
const r = @import("runtime.zig");
const http = @import("http.zig");
const b = @import("bsky.zig");

pub fn run() !void {
    r.deadline = r.now() + 480;
    const card = try @import("card.zig").render(&.{.{
        .artist = "test",
        .title = "test",
        .uri = "",
        .url = "",
        .art = "",
        .kind = "track",
    }}, "smoke");
    const tone = try r.run(&.{
        "ffmpeg",                         "-nostdin", "-v",  "error",  "-f", "lavfi", "-i",
        "sine=frequency=440:duration=12", "-f",       "mp3", "pipe:1",
    });
    if (tone.len == 0 or card.len == 0) return error.Media;
    std.debug.print("smoke: media ok\n", .{});
    try r.open();
    defer r.close();
    try r.exec("set default_transaction_read_only=on", &.{});
    try r.exec("select name from plyr_moderation.herald_cursor limit 1", &.{});
    try r.exec("select name from plyr_moderation.rule_cursors limit 1", &.{});
    try r.exec(r.sqlFile("waiting"), &.{"1"});
    std.debug.print("smoke: database reads ok\n", .{});
    const page = try (http.Request{ .url = r.fmt("{s}/xrpc/fm.plyr.unspecced.listTracks?limit=1", .{r.env("HERALD_APPVIEW_URL", "https://api.plyr.fm")}) }).json();
    _ = try r.array(page, "data");
    std.debug.print("smoke: appview ok\n", .{});
    var lookup = @import("aliases.zig").Lookup{ .allocator = r.a };
    const mb = try lookup.fetch("artist?query=artist%3A%22Mozart%22&limit=1");
    std.debug.print("smoke: MusicBrainz ok\n", .{});
    const artists = try r.array(mb, "artists");
    if (artists.len == 0) return error.NoArtist;
    const popular = try (http.Request{ .url = "https://api.listenbrainz.org/1/popularity/artist", .body = r.json(.{ .artist_mbids = .{try r.required(artists[0], "id")} }) }).json();
    if (popular != .array) return error.InvalidPopularity;
    std.debug.print("smoke: ListenBrainz ok\n", .{});
    const session = try b.call("com.atproto.server.getSession", null);
    if (!r.eq(r.str(session, "did"), b.did())) return error.WrongBot;
    _ = try r.array(try b.call("chat.bsky.convo.listConvos?limit=1", null), "convos");
    std.debug.print("smoke: bot identity and chat access ok\n", .{});
    const boundary = "plyr-smoke-mp3-2026";
    const part = "--" ++ boundary ++ "\r\nContent-Disposition: form-data; name=\"";
    const response = try (http.Request{
        .url = "https://enterprise.audd.io/",
        .timeout = 180,
        .content_type = "multipart/form-data; boundary=" ++ boundary,
        .body = r.fmt(part ++ "api_token\"\r\n\r\n{s}\r\n" ++
            part ++ "limit\"\r\n\r\n1\r\n" ++
            part ++ "accurate_offsets\"\r\n\r\n1\r\n" ++
            part ++ "file\"; filename=\"tone.mp3\"\r\nContent-Type: audio/mpeg\r\n\r\n{s}\r\n--" ++ boundary ++ "--\r\n", .{ try r.need("AUDD_API_TOKEN"), tone }),
    }).json();
    const code = r.get(r.get(response, "error"), "error_code");
    if (code == .integer) std.debug.print("AuDD error code {d}\n", .{code.integer});
    _ = try @import("evidence.zig").evidence(response, 1, &.{});
    std.debug.print("smoke: AuDD ok\n", .{});
    _ = try @import("scan.zig").checkCover(card);
    std.debug.print("smoke: Claude cover ok\n", .{});
    const config = try r.parse(@embedFile("rules.json"));
    const model = try r.required(r.get(config, "triage"), "model");
    const prompt = try r.parse(@embedFile("triage_prompt.json"));
    const answer = try http.claude(model, .{ .string = r.replace(prompt.string, "{item}", "Synthetic smoke check. No live review. Ask for a person.") }, false);
    _ = try r.required(answer, "decision");
    _ = try r.required(answer, "reason");
    if (r.get(answer, "sure") != .bool) return error.BadVerdict;
    std.debug.print("smoke: Claude triage ok\n", .{});
    std.debug.print("smoke complete\n", .{});
}
