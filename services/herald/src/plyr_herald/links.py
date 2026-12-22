"""Links into next's site.

Ids mirror packages/core/src/record-ids.ts (and the zig and edge copies): a record
from a did:plc account is `<prefix><plc id>.<rkey>`, anything else is base64url
of the whole AT-URI.
"""

import base64
import re

_SHORT_URI = re.compile(r'^at://did:plc:([a-z2-7]{24})/([a-z.]+)/([A-Za-z0-9._~-]{1,512})$')
_COLLECTION = {'trk_': 'fm.plyr.track', 'alb_': 'fm.plyr.list', 'pls_': 'fm.plyr.list'}


def record_id(prefix: str, uri: str) -> str:
    short = _SHORT_URI.match(uri)
    if short and short[2] == _COLLECTION[prefix] and short[3] not in ('.', '..'):
        return f'{prefix}{short[1]}.{short[3]}'
    return prefix + base64.urlsafe_b64encode(uri.encode()).decode().rstrip('=')


def track_url(site: str, uri: str) -> str:
    return f'{site}/track/{record_id("trk_", uri)}'


def list_url(site: str, uri: str, kind: str) -> str:
    if kind == 'album':
        return f'{site}/album/{record_id("alb_", uri)}'
    return f'{site}/playlist/{record_id("pls_", uri)}'


def display(url: str, limit: int = 34) -> str:
    """Link text the way bluesky's composer shows it: no scheme, long paths cut."""
    text = url.removeprefix('https://').removeprefix('http://')
    return text if len(text) <= limit else text[: limit - 1] + '…'
