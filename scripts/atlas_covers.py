"""one small picture holding every cover on the atlas, so the whole map has its art at once.

the sheet is stored in the cover art bucket under its own CID, where the audio
service already serves it (`media.plyr.fm/images/{cid}`, immutable). the map
carries where to find it and which cover sits in which cell.
"""

import base64
import hashlib
import io
import math
import re
from concurrent.futures import ThreadPoolExecutor

import httpx
from PIL import Image, ImageOps

CELL = 64
BUCKET = "plyr-next-images"
ORIGIN = "https://media.plyr.fm"
MAX_BYTES = 30_000_000
LEGACY_BUCKET = "https://pub-7ea7ea9a6f224f4f8c0321a2bb008c5a.r2.dev/images/"


def sources(url: str) -> list[str]:
    """small copies of a cover first, then the original (as core's artwork.ts)."""
    url = url.replace(LEGACY_BUCKET, "https://images.plyr.fm/images/")
    if url.startswith("https://images.plyr.fm/"):
        return [re.sub(r"\.\w+$", "_thumb.webp", url), url]
    if url.startswith(f"{ORIGIN}/images/"):
        return [f"{url}&w=96", url]
    return [url]


def load(client: httpx.Client, url: str) -> Image.Image | None:
    for source in sources(url):
        try:
            resp = client.get(source, timeout=30, follow_redirects=True)
            resp.raise_for_status()
            if len(resp.content) > MAX_BYTES:
                continue
            with Image.open(io.BytesIO(resp.content)) as picture:
                upright = ImageOps.exif_transpose(picture).convert("RGB")
            return ImageOps.fit(upright, (CELL, CELL), Image.Resampling.LANCZOS)
        except (httpx.HTTPError, OSError, ValueError, Image.DecompressionBombError):
            continue
    return None


def cid(body: bytes) -> str:
    """CIDv1, raw, sha-256: what the audio service calls a stored image."""
    digest = b"\x01\x55\x12\x20" + hashlib.sha256(body).digest()
    return "b" + base64.b32encode(digest).decode().lower().rstrip("=")


def build(client: httpx.Client, urls: list[str]) -> tuple[bytes, dict] | None:
    """the sheet's bytes and what the map says about it; covers that won't load are left out."""
    wanted = sorted({url for url in urls if url})
    with ThreadPoolExecutor(12) as pool:
        loaded = pool.map(lambda url: load(client, url), wanted)
        found = [
            (url, art) for url, art in zip(wanted, loaded, strict=True) if art is not None
        ]
    if not found:
        return None
    cols = math.ceil(math.sqrt(len(found)))
    sheet = Image.new("RGB", (cols * CELL, math.ceil(len(found) / cols) * CELL))
    for i, (_, art) in enumerate(found):
        sheet.paste(art, (i % cols * CELL, i // cols * CELL))
    out = io.BytesIO()
    sheet.save(out, "WEBP", quality=80, method=6)
    body = out.getvalue()
    return body, {
        "src": f"{ORIGIN}/images/{cid(body)}",
        "cell": CELL,
        "cols": cols,
        "urls": [url for url, _ in found],
    }


def store(client: httpx.Client, account: str, token: str, body: bytes) -> None:
    resp = client.put(
        f"https://api.cloudflare.com/client/v4/accounts/{account}/r2/buckets/{BUCKET}/objects/images/{cid(body)}",
        content=body,
        headers={"authorization": f"Bearer {token}", "content-type": "image/webp"},
        timeout=60,
    )
    resp.raise_for_status()
