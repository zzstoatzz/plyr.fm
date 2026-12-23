"""Telling the moderators what was just uploaded.

Each run sends every moderator one direct message naming the tracks that came
in since the last run, each linked to its page. An album uploaded in one go is
one message, not one per track.
"""

from collections.abc import Sequence
from dataclasses import dataclass

from .links import track_url
from .queue import MAX_CHARS, NAME_CHARS, clip
from .text import Segment, length


@dataclass(frozen=True)
class Upload:
    uri: str
    title: str
    artist: str
    # when the rules worker first saw it, the order they're told in
    seen_at_us: int


def _name(upload: Upload, site: str) -> list[Segment]:
    return [
        Segment(clip(upload.title, NAME_CHARS), track_url(site, upload.uri)),
        Segment(f' by {clip(upload.artist, NAME_CHARS)}'),
    ]


def render(uploads: Sequence[Upload], site: str) -> list[Segment] | None:
    """One message for a run's uploads, as many named as fit, None when there are none."""
    if not uploads:
        return None
    if len(uploads) == 1:
        return [Segment('new track: '), *_name(uploads[0], site)]
    shown = len(uploads)
    while True:
        segments = [Segment(f'{len(uploads)} new tracks')]
        for upload in uploads[:shown]:
            segments += [Segment('\n· '), *_name(upload, site)]
        if shown < len(uploads):
            segments.append(Segment(f'\n· and {len(uploads) - shown} more'))
        if length(segments) <= MAX_CHARS or shown == 1:
            return segments
        shown -= 1
