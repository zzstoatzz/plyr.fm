"""What a recording check found, read back from the flag it left.

Osprey writes one line per recording it heard playing through an upload
(next/services/osprey/src/plyr_osprey/evidence.py `SongEvidence.describe`):
`Artist - Title (m:ss-m:ss)`, the span being where in the upload it played.
"""

import re
from dataclasses import dataclass

_LINE = re.compile(r'^(?P<artist>.+?) - (?P<title>.+) \((?P<start>\d+(?::\d\d){1,2})-(?P<end>\d+(?::\d\d){1,2})\)$')
_SELF_MATCH_MIN_SLUG_LEN = 4


@dataclass(frozen=True)
class Heard:
    artist: str
    title: str
    start: int
    end: int

    @property
    def seconds(self) -> int:
        return max(0, self.end - self.start)


def _clock(text: str) -> int:
    total = 0
    for part in text.split(':'):
        total = total * 60 + int(part)
    return total


def recordings(reason: str | None) -> list[Heard]:
    """Every recording a flag names; lines that aren't one are skipped."""
    found = []
    for line in (reason or '').splitlines():
        match = _LINE.match(line.strip())
        if match:
            found.append(Heard(match['artist'], match['title'], _clock(match['start']), _clock(match['end'])))
    return found


def _slug(name: str) -> str:
    return ''.join(c for c in name.lower() if c.isalnum())


def credited_to(artist: str, *names: str | None) -> bool:
    """Whether a recording's artist is one of the uploader's names, the way
    Osprey's self-match check compares them: letters and digits only, either
    containing the other, and long enough not to match by accident."""
    m = _slug(artist)
    if len(m) < _SELF_MATCH_MIN_SLUG_LEN:
        return False
    for name in names:
        c = _slug(name or '')
        if len(c) >= _SELF_MATCH_MIN_SLUG_LEN and (c in m or m in c):
            return True
    return False
