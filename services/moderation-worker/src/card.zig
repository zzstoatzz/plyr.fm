const std = @import("std");
const r = @import("runtime.zig");
const Temp = @import("media.zig").Temp;
const S = r.S;
const Handle = *anyopaque;
extern fn cairo_image_surface_create_for_data([*]u8, c_int, c_int, c_int, c_int) Handle;
extern fn cairo_surface_destroy(Handle) void;
extern fn cairo_surface_flush(Handle) void;
extern fn cairo_create(Handle) Handle;
extern fn cairo_destroy(Handle) void;
extern fn cairo_set_source_rgb(Handle, f64, f64, f64) void;
extern fn cairo_paint(Handle) void;
extern fn cairo_move_to(Handle, f64, f64) void;
extern fn cairo_set_font_size(Handle, f64) void;
extern fn cairo_select_font_face(Handle, [*:0]const u8, c_int, c_int) void;
extern fn cairo_show_text(Handle, [*:0]const u8) void;
extern fn cairo_rectangle(Handle, f64, f64, f64, f64) void;
extern fn cairo_fill(Handle) void;
extern fn cairo_status(Handle) c_int;
fn text(ctx: Handle, x: f64, y: f64, size: f64, value: S) void {
    cairo_move_to(ctx, x, y);
    cairo_set_font_size(ctx, size);
    cairo_show_text(ctx, r.z(value).ptr);
}

fn tile(url: S, w: usize, h: usize) !S {
    if (url.len == 0) return error.Missing;
    const body = try (@import("http.zig").Request{ .url = url, .limit = 25000000, .timeout = 20 }).send();
    const file = try Temp.make(body);
    defer file.remove();
    const pixels = try r.run(&.{
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "png_pipe,jpeg_pipe,webp_pipe,gif,bmp_pipe,tiff_pipe",
        "-max_pixels",
        "178000000",
        "-i",
        file.path,
        "-frames:v",
        "1",
        "-vf",
        r.fmt("scale={d}:{d}:force_original_aspect_ratio=increase,crop={d}:{d}", .{ w, h, w, h }),
        "-pix_fmt",
        "bgra",
        "-f",
        "rawvideo",
        "pipe:1",
    });
    if (pixels.len != w * h * 4) return error.InvalidImage;
    return pixels;
}

pub fn render(tracks: []const @import("digest.zig").Item, date: S) !S {
    const data = try r.a.alloc(u8, 1200 * 675 * 4);
    const surface = cairo_image_surface_create_for_data(data.ptr, 1, 1200, 675, 4800);
    defer cairo_surface_destroy(surface);
    const ctx = cairo_create(surface);
    defer cairo_destroy(ctx);
    cairo_set_source_rgb(ctx, 0.051, 0.067, 0.09);
    cairo_paint(ctx);
    cairo_select_font_face(ctx, "sans", 0, 1);
    cairo_set_source_rgb(ctx, 0.56, 0.70, 1);
    text(ctx, 56, 85, 30, date);
    cairo_set_source_rgb(ctx, 0.93, 0.95, 0.98);
    text(ctx, 56, 300, if (tracks.len >= 100) 72 else 88, r.fmt("{d} new", .{tracks.len}));
    text(ctx, 56, 410, 96, if (tracks.len == 1) "track" else "tracks");
    text(ctx, 56, 610, 36, "plyr.fm");
    const n = @min(4, tracks.len);
    for (tracks[0..n], 0..) |item, i| {
        const w: usize = if (n == 1 or (n == 3 and i == 2)) 584 else 287;
        const h: usize = if (n < 3) 562 else 276;
        const x = 560 + (i % 2) * 297;
        const y = 56 + (i / 2) * 286;
        cairo_set_source_rgb(ctx, 0.12, 0.21, 0.38);
        cairo_rectangle(ctx, @floatFromInt(x), @floatFromInt(y), @floatFromInt(w), @floatFromInt(h));
        cairo_fill(ctx);
        cairo_set_source_rgb(ctx, 0.56, 0.70, 1);
        text(ctx, @floatFromInt(x + 30), @floatFromInt(y + h / 2 + 26), 80, r.cut(item.title, 1));
    }
    if (cairo_status(ctx) != 0) return error.Card;
    cairo_surface_flush(surface);
    for (tracks[0..n], 0..) |item, i| {
        const w: usize = if (n == 1 or (n == 3 and i == 2)) 584 else 287;
        const h: usize = if (n < 3) 562 else 276;
        const x = 560 + (i % 2) * 297;
        const y = 56 + (i / 2) * 286;
        const pixels = tile(item.art, w, h) catch continue;
        for (0..h) |j| {
            const offset = ((j + y) * 1200 + x) * 4;
            @memcpy(data[offset..][0 .. w * 4], pixels[j * w * 4 ..][0 .. w * 4]);
        }
    }
    const t = try Temp.make(data);
    defer t.remove();
    return r.run(&.{
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-f",
        "rawvideo",
        "-pixel_format",
        "bgra",
        "-video_size",
        "1200x675",
        "-i",
        t.path,
        "-frames:v",
        "1",
        "-c:v",
        "mjpeg",
        "-q:v",
        "4",
        "-f",
        "image2pipe",
        "pipe:1",
    });
}
