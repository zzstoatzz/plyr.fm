"""a cover with only what draws it, before it goes to your PDS.

Anything else in the file is left out. Nothing is decoded or compressed again. The site and the app
do the same in packages/core/src/publishing/image-metadata.ts, held to the same fixtures.
"""

from __future__ import annotations

import struct
import zlib

EXIF = b"Exif\0\0"
# PNG chunks beyond the critical ones that change what is drawn
PNG_KEPT = frozenset(
    b"tRNS gAMA cHRM sRGB iCCP cICP mDCV mDCv cLLI cLLi sBIT bKGD hIST pHYs sPLT"
    b" acTL fcTL fdAT".split()
)
WEBP_PIXELS = frozenset((b"VP8 ", b"VP8L", b"ANMF"))
WEBP_KEPT = WEBP_PIXELS | {b"ALPH", b"ANIM", b"ICCP"}
GIF_APPS = frozenset((b"NETSCAPE2.0", b"ANIMEXTS1.0", b"ICCRGBG1012"))


def _drawn_tiff(tiff: bytes) -> bytes:
    """EXIF holding only what changes the drawing: a rotation, and Adobe RGB colors."""
    order = {b"II": "<", b"MM": ">"}.get(tiff[:2])
    if not order or len(tiff) < 8:
        return b""

    def entry(directory: int, wanted: int) -> int | None:
        if directory < 8 or directory + 2 > len(tiff):
            return None
        for index in range(struct.unpack_from(order + "H", tiff, directory)[0]):
            at = directory + 2 + index * 12
            if at + 12 > len(tiff):
                return None
            if struct.unpack_from(order + "H", tiff, at)[0] == wanted:
                return at + 8
        return None

    def pointer(directory: int, wanted: int) -> int:
        at = entry(directory, wanted)
        return 0 if at is None else struct.unpack_from(order + "I", tiff, at)[0]

    first = struct.unpack_from(order + "I", tiff, 4)[0]
    at = entry(first, 0x0112)
    orientation = 1 if at is None else struct.unpack_from(order + "H", tiff, at)[0]
    if not 1 <= orientation <= 8:
        orientation = 1
    interop = entry(pointer(pointer(first, 0x8769), 0xA005), 1)
    adobe = interop is not None and tiff[interop : interop + 3] == b"R03"
    if orientation == 1 and not adobe:
        return b""

    def short(tag: int, value: int) -> bytes:
        return struct.pack(">HHIHH", tag, 3, 1, value, 0)

    def long(tag: int, value: int) -> bytes:
        return struct.pack(">HHII", tag, 4, 1, value)

    end = bytes(4)
    header = b"MM\0*\0\0\0\x08"
    if not adobe:
        return header + b"\0\x01" + short(0x0112, orientation) + end
    return b"".join(
        (
            header,
            b"\0\x02" + short(0x0112, orientation) + long(0x8769, 38) + end,
            b"\0\x02" + short(0xA001, 0xFFFF) + long(0xA005, 68) + end,
            b"\0\x01" + struct.pack(">HHI", 1, 2, 4) + b"R03\0" + end,
        )
    )


def _jpeg(data: bytes) -> bytes | None:
    kept: list[bytes] = []
    tiff: bytes | None = None
    at, scanned, jfif = 2, False, 0
    while at < len(data):
        if data[at] != 0xFF:
            return None
        while data[at + 1 : at + 2] == b"\xff":
            at += 1
        marker = data[at + 1] if at + 1 < len(data) else 0
        # what follows the end is not this picture: a depth map, a clip, a second copy
        if marker == 0xD9:
            kept.append(data[at : at + 2])
            scanned = True
            break
        if at + 4 > len(data):
            break
        if marker < 0xC0 or 0xD0 <= marker <= 0xD8:
            return None
        end = at + 2 + int.from_bytes(data[at + 2 : at + 4], "big")
        if end < at + 4 or end > len(data):
            break
        segment, body = data[at:end], data[at + 4 : end]
        if 0xE0 <= marker <= 0xEF:
            if marker == 0xE0 and body.startswith(b"JFIF\0") and not kept:
                # without the small preview picture a JFIF header may carry
                kept.append(b"\xff\xe0\0\x10" + body[:12].ljust(12, b"\0") + b"\0\0")
                jfif = 1
            elif (marker == 0xE2 and body.startswith(b"ICC_PROFILE\0")) or (
                marker == 0xEE and body.startswith(b"Adobe")
            ):
                kept.append(segment)
            elif marker == 0xE1 and tiff is None and body.startswith(EXIF):
                tiff = _drawn_tiff(body[6:])
        elif marker != 0xFE:
            kept.append(segment)
        at = end
        if marker != 0xDA:
            continue
        scanned = True
        following = at
        # inside a scan, ff 00 is a data byte and ff d0-d7 a restart; the rest is the next segment
        while True:
            following = data.find(b"\xff", following)
            if following < 0 or following + 1 >= len(data):
                following = len(data)
                break
            code = data[following + 1]
            if code == 0xFF:
                following += 1
            elif code == 0 or 0xD0 <= code <= 0xD7:
                following += 2
            else:
                break
        kept.append(data[at:following])
        at = following
    if not scanned:
        return None
    if tiff:
        kept.insert(jfif, b"\xff\xe1" + struct.pack(">H", len(tiff) + 8) + EXIF + tiff)
    return data[:2] + b"".join(kept)


def _png(data: bytes) -> bytes | None:
    kept: list[bytes] = []
    tiff: bytes | None = None
    at, after_header, pixels, ended = 8, 0, False, False
    while not ended and at + 12 <= len(data):
        kind, end = data[at + 4 : at + 8], at + 12 + int.from_bytes(data[at : at + 4], "big")
        if end > len(data):
            break
        if kind == b"eXIf":
            tiff = _drawn_tiff(data[at + 8 : end - 4]) if tiff is None else tiff
        # a capital first letter marks a chunk no reader may skip
        elif kind[:1].isupper() or kind in PNG_KEPT:
            kept.append(data[at:end])
        if kind == b"IHDR":
            after_header = len(kept)
        pixels = pixels or kind == b"IDAT"
        ended = kind == b"IEND"
        at = end
    if not after_header:
        return None
    if not ended and data[at + 4 : at + 8] == b"IDAT":
        # cut short: a last, partial run of pixels still draws
        kept.append(data[at:])
        pixels = True
    if not pixels:
        return None
    if tiff:
        chunk = b"eXIf" + tiff
        kept.insert(
            after_header,
            struct.pack(">I", len(tiff)) + chunk + struct.pack(">I", zlib.crc32(chunk)),
        )
    return data[:8] + b"".join(kept)


def _webp(data: bytes) -> bytes | None:
    kept: list[bytes] = []
    tiff: bytes | None = None
    extended: int | None = None
    at, pixels = 12, False
    while at + 8 <= len(data):
        kind, length = data[at : at + 4], int.from_bytes(data[at + 4 : at + 8], "little")
        end = at + 8 + length
        if end > len(data):
            return None
        if kind == b"VP8X" and extended is None and length >= 10:
            extended = len(kept)
            kept.append(data[at:end])
        elif kind == b"EXIF":
            tiff = _drawn_tiff(data[at + 8 : end].removeprefix(EXIF)) if tiff is None else tiff
        elif kind in WEBP_KEPT:
            kept.append(data[at:end] + bytes(length & 1))
            pixels = pixels or kind in WEBP_PIXELS
        at = end + (length & 1)
    if not pixels:
        return None
    if extended is not None:
        head = bytearray(kept[extended])
        head[8] = head[8] & ~0x0C | (0x08 if tiff else 0)
        kept[extended] = bytes(head)
        if tiff:
            kept.append(b"EXIF" + struct.pack("<I", len(tiff)) + tiff)
    body = b"WEBP" + b"".join(kept)
    return b"RIFF" + struct.pack("<I", len(body)) + body


def _gif(data: bytes) -> bytes | None:
    if len(data) < 13:
        return None

    def table(flags: int) -> int:
        return 3 << (flags & 7) + 1 if flags & 0x80 else 0

    def blocks(start: int) -> int:
        while start < len(data) and data[start]:
            start += data[start] + 1
        return start + 1

    at, pixels = 13 + table(data[10]), False
    kept = [data[:at]]
    while at < len(data):
        keep = True
        if data[at] == 0x2C and at + 10 <= len(data):
            end = blocks(at + 11 + table(data[at + 9]))
            pixels = True
        elif data[at] == 0x21:
            end = blocks(at + 2)
            label = data[at + 1 : at + 2]
            keep = label == b"\xf9" or (label == b"\xff" and data[at + 3 : at + 14] in GIF_APPS)
        else:
            break
        if keep:
            kept.append(data[at:end])
        at = end
    if not pixels:
        return None
    # a file cut short mid-frame has no end to mark
    return b"".join(kept) + (b"" if at > len(data) else b";")


def picture_only(data: bytes) -> bytes | None:
    """the same picture with only what draws it; None when it isn't a readable image."""
    if data.startswith(b"\xff\xd8\xff"):
        return _jpeg(data)
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return _png(data)
    if data.startswith(b"GIF8"):
        return _gif(data)
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return _webp(data)
    return None


def read_picture(data: bytes, name: str) -> bytes:
    """the bytes of a cover to upload."""
    picture = picture_only(data)
    if picture is None:
        raise ValueError(f"{name} isn't an image that can be read")
    return picture
