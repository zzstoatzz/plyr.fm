"""The picture on the daily post: the day, the count, and up to four covers."""

import hashlib
import io
import os
from collections.abc import Callable
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps

from .digest import Item

WIDTH, HEIGHT = 1200, 675
BG = (13, 17, 23)
INK = (238, 242, 251)
SOFT = (143, 178, 255)
RING = (79, 134, 255)
FONTS = Path(os.environ.get('HERALD_FONTS', Path(__file__).resolve().parents[4] / 'apps' / 'web' / 'static' / 'fonts'))
PAD = 56
GAP = 10


def _font(name: str, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    try:
        return ImageFont.truetype(str(FONTS / name), size)
    except OSError:
        return ImageFont.load_default(size)


def _placeholder(item: Item, size: tuple[int, int]) -> Image.Image:
    digest = hashlib.sha256(item.uri.encode()).digest()
    start, end = (
        (digest[0], digest[1] // 2, digest[2]),
        (digest[3] // 2 + 100, digest[4] // 2 + 100, digest[5] // 2 + 128),
    )
    tile = Image.new('RGB', size)
    draw = ImageDraw.Draw(tile)
    for y in range(size[1]):
        t = y / max(1, size[1] - 1)
        draw.line([(0, y), (size[0], y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(start, end)))
    return tile


def _cover(item: Item, size: tuple[int, int], fetch: Callable[[str], bytes | None]) -> Image.Image:
    raw = fetch(item.artwork_url) if item.artwork_url else None
    if raw:
        try:
            with Image.open(io.BytesIO(raw)) as image:
                return ImageOps.fit(image.convert('RGB'), size, Image.Resampling.LANCZOS)
        except (OSError, ValueError, Image.DecompressionBombError):  # an unreadable cover gets the placeholder
            pass
    return _placeholder(item, size)


def _boxes(count: int, left: int, top: int, right: int, bottom: int) -> list[tuple[int, int, int, int]]:
    width, height = right - left, bottom - top
    half_w, half_h = (width - GAP) // 2, (height - GAP) // 2
    if count == 1:
        return [(left, top, right, bottom)]
    if count == 2:
        return [(left, top, left + half_w, bottom), (left + half_w + GAP, top, right, bottom)]
    tops = [(left, top, left + half_w, top + half_h), (left + half_w + GAP, top, right, top + half_h)]
    if count == 3:
        return tops + [(left, top + half_h + GAP, right, bottom)]
    return tops + [
        (left, top + half_h + GAP, left + half_w, bottom),
        (left + half_w + GAP, top + half_h + GAP, right, bottom),
    ]


def _rounded(tile: Image.Image, radius: int = 14) -> Image.Image:
    mask = Image.new('L', tile.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([(0, 0), tile.size], radius=radius, fill=255)
    return mask


def render(items: tuple[Item, ...], date_label: str, count: int, fetch: Callable[[str], bytes | None]) -> bytes:
    canvas = Image.new('RGB', (WIDTH, HEIGHT), BG)
    draw = ImageDraw.Draw(canvas)
    for y in range(PAD + 40, HEIGHT, 56):  # ruled lines, as on the profile banner
        draw.line([(0, y), (WIDTH, y)], fill=(25, 32, 46), width=1)

    draw.text((PAD, PAD), date_label.upper(), font=_font('ComicNeue-Bold.ttf', 30), fill=SOFT)
    noun = 'track' if count == 1 else 'tracks'
    draw.multiline_text((PAD, 230), f'{count} new\n{noun}', font=_font('ComicNeue-Bold.ttf', 104), fill=INK, spacing=6)
    cx, cy = PAD + 18, HEIGHT - PAD - 18
    draw.ellipse([(cx - 18, cy - 18), (cx + 18, cy + 18)], outline=RING, width=4)
    draw.ellipse([(cx - 7, cy - 7), (cx + 7, cy + 7)], fill=RING)
    draw.text((cx + 32, cy - 22), 'plyr.fm', font=_font('ComicNeue-Bold.ttf', 36), fill=INK)

    shown = items[:4]
    for item, box in zip(shown, _boxes(len(shown), 560, PAD, WIDTH - PAD, HEIGHT - PAD)):
        size = (box[2] - box[0], box[3] - box[1])
        tile = _cover(item, size, fetch)
        canvas.paste(tile, box[:2], _rounded(tile))

    out = io.BytesIO()
    # jpeg keeps a card of photos under bluesky's ~1MB image limit
    canvas.save(out, format='JPEG', quality=88, optimize=True)
    return out.getvalue()
