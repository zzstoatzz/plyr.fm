"""Post text as segments, some of them links.

Bluesky doesn't find links in text: a link is a facet, a byte range into the
text. Posts are built as segments and only joined when sent, so a trimmed
reason can never shift a link off its range.
"""

from dataclasses import dataclass

# bluesky's limit is 300 graphemes; characters are a safe stand-in for the
# text this service writes
MAX_CHARS = 300


@dataclass(frozen=True)
class Segment:
    text: str
    link: str | None = None


def length(segments: list[Segment] | tuple[Segment, ...]) -> int:
    return sum(len(segment.text) for segment in segments)


def plain(segments: list[Segment] | tuple[Segment, ...]) -> str:
    return ''.join(segment.text for segment in segments)
