const std = @import("std");
const r = @import("runtime.zig");
const S = r.S;
extern fn mkstemp([*:0]u8) c_int;
extern fn write(c_int, [*]const u8, usize) isize;
extern fn close(c_int) c_int;
extern fn unlink([*:0]const u8) c_int;

pub const Temp = struct {
    path: [:0]const u8,
    pub fn make(data: S) !Temp {
        const path = try r.a.dupeSentinel(u8, "/tmp/plyr-image-XXXXXX", 0);
        const fd = mkstemp(path.ptr);
        if (fd < 0) return error.TempFile;
        defer _ = close(fd);
        const result = Temp{ .path = path };
        errdefer result.remove();
        var rest = data;
        while (rest.len > 0) {
            const n = write(fd, rest.ptr, rest.len);
            if (n <= 0) return error.TempFile;
            rest = rest[@intCast(n)..];
        }
        return result;
    }
    pub fn remove(t: Temp) void {
        _ = unlink(t.path.ptr);
    }
};

const Image = struct { bytes: S, mime: S };
pub fn sendable(data: S) !Image {
    const t = try Temp.make(data);
    defer t.remove();
    const formats = "png_pipe,jpeg_pipe,webp_pipe,gif,bmp_pipe,tiff_pipe";
    if (data.len <= 1500000) {
        const info = try r.parse(try r.run(&.{
            "ffprobe",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            formats,
            "-show_entries",
            "stream=codec_name,width,height",
            "-of",
            "json",
            t.path,
        }));
        const streams = try r.array(info, "streams");
        if (streams.len == 0) return error.InvalidImage;
        const stream = streams[0];
        const width = r.get(stream, "width");
        const height = r.get(stream, "height");
        const codec = r.str(stream, "codec_name");
        if (width == .integer and height == .integer and width.integer > 0 and height.integer > 0 and @max(width.integer, height.integer) <= 1568) {
            for ([_]S{ "mjpeg", "png", "webp", "gif" }, [_]S{ "image/jpeg", "image/png", "image/webp", "image/gif" }) |name, mime| {
                if (r.eq(codec, name)) return .{ .bytes = data, .mime = mime };
            }
        }
    }
    const jpeg = try r.run(&.{
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        formats,
        "-max_pixels",
        "178000000",
        "-i",
        t.path,
        "-frames:v",
        "1",
        "-vf",
        "scale=w='min(1568,iw)':h='min(1568,ih)':force_original_aspect_ratio=decrease",
        "-c:v",
        "mjpeg",
        "-q:v",
        "3",
        "-f",
        "image2pipe",
        "pipe:1",
    });
    if (jpeg.len == 0) return error.InvalidImage;
    return .{ .bytes = jpeg, .mime = "image/jpeg" };
}
