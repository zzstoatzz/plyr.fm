"""plyr.fm ids <-> AT URIs.

mirrors packages/core/src/record-ids.ts (and the zig and edge copies): a track
from a did:plc account is `trk_<plc id>.<rkey>`; anything else is the type
prefix plus base64url of the whole AT URI. playlists use `pls_`, albums
`alb_`.
"""

from __future__ import annotations

import base64
import re
import secrets
import threading
import time

SHORT_COLLECTION = {
    "trk_": "fm.plyr.track",
    "alb_": "fm.plyr.list",
    "pls_": "fm.plyr.list",
}
_SHORT_URI = re.compile(r"^at://did:plc:([a-z2-7]{24})/([a-z.]+)/([A-Za-z0-9._~-]{1,512})$")
_SHORT_ID = re.compile(r"^(trk|alb|pls)_([a-z2-7]{24})\.([A-Za-z0-9._~-]{1,512})$")
_LONG_ID = re.compile(r"^(?:trk|alb|pls)_([A-Za-z0-9_-]+)$")
_WEB_PATH = re.compile(r"^https?://[^/]+/(?:track|playlist|album)/([^/?#]+)")


TID_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz"
_clock_lock = threading.Lock()
_last_tick = 0


def new_tid() -> str:
    """a record key made from the time, never the same twice in one process."""
    global _last_tick
    with _clock_lock:
        _last_tick = max(_last_tick + 1, time.time_ns() // 1000)
        value = (_last_tick << 10) | secrets.randbits(10)
    return "".join(TID_ALPHABET[(value >> shift) & 31] for shift in range(60, -1, -5))


def _opaque(prefix: str, uri: str) -> str:
    short = _SHORT_URI.match(uri)
    if short and short.group(2) == SHORT_COLLECTION[prefix] and short.group(3) not in (".", ".."):
        return f"{prefix}{short.group(1)}.{short.group(3)}"
    encoded = base64.urlsafe_b64encode(uri.encode()).decode().rstrip("=")
    return prefix + encoded


def id_from_uri(uri: str) -> str:
    """the id plyr.fm shows for a track or list AT URI."""
    if "/space/" in uri or uri.startswith("at:space/"):
        raise ValueError("private records have no public ID")
    if "/fm.plyr.track/" in uri:
        return _opaque("trk_", uri)
    return _opaque("pls_", uri)


def uri_from_id(value: str) -> str:
    """the AT URI inside a plyr.fm id; anything else comes back unchanged."""
    short = _SHORT_ID.match(value)
    if short:
        if short.group(3) in (".", ".."):
            return value
        collection = SHORT_COLLECTION[f"{short.group(1)}_"]
        return f"at://did:plc:{short.group(2)}/{collection}/{short.group(3)}"
    long = _LONG_ID.match(value)
    if not long:
        return value
    payload = long.group(1)
    try:
        uri = base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)).decode()
    except (ValueError, UnicodeDecodeError):
        return value
    return uri if uri.startswith("at://") else value


def parse_ref(ref: str | int) -> tuple[str, str | int]:
    """turn what a person pastes into ("uri", at-uri) or ("legacy", int).

    accepts an AT URI, a plyr.fm id (trk_..., pls_..., alb_...), a plyr.fm
    link, or a numeric id from an old plyr.fm link.
    """
    if isinstance(ref, int):
        return ("legacy", ref)
    value = ref.strip()
    web = _WEB_PATH.match(value)
    if web:
        value = web.group(1)
    if value.isdigit():
        return ("legacy", int(value))
    uri = uri_from_id(value)
    if "/space/" in uri or uri.startswith("at:space/"):
        raise ValueError("use tracks.private() for private records")
    if not uri.startswith("at://"):
        msg = f"not a plyr.fm id, link or AT URI: {ref!r}"
        raise ValueError(msg)
    return ("uri", uri)


def split_uri(uri: str) -> tuple[str, str, str]:
    """(repo, collection, rkey) of an AT URI."""
    parts = uri.removeprefix("at://").split("/")
    if len(parts) != 3:
        msg = f"not a record AT URI: {uri!r}"
        raise ValueError(msg)
    return parts[0], parts[1], parts[2]
