"""The daily list of new uploads.

A track makes the list when anyone can play it and next's latest feed shows
it: the feed already leaves out what's hidden by a decision, labeled sexual or
copyright, held for a scan, or tagged with a default hidden tag such as ai.
On top of that the list leaves out closed and supporter-only tracks (a link
most people can't play) and tracks from accounts labeled ai.

A track is listed once. A track indexed after the evening's post goes in the
next day's, as long as it is under two days old.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from .links import display, list_url
from .text import MAX_CHARS, Segment, length

LOOKBACK = timedelta(hours=48)
NAME_MAX_CHARS = 40
TITLE_MAX_CHARS = 80
ALT_MAX_CHARS = 1900


@dataclass(frozen=True)
class Item:
    uri: str
    title: str
    artist: str
    url: str
    artwork_url: str | None


@dataclass(frozen=True)
class Digest:
    day: str  # the local date, yyyy-mm-dd
    tracks: tuple[Item, ...]
    lists: tuple[Item, ...]  # title is the list's name, artist its owner, plus kind in the url


def _parse(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp)


def _cut(text: str, limit: int) -> str:
    text = ' '.join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + '…'


def listable_track(track: dict[str, Any], since: datetime) -> bool:
    access = track.get('access') or {}
    if access.get('visibility', 'public') != 'public' or access.get('gate') or access.get('space_uri'):
        return False
    moderation = track.get('moderation') or {}
    if 'ai' in (moderation.get('account_labels') or []):
        return False
    created = (track.get('metadata') or {}).get('created_at')
    return bool(created) and _parse(created) >= since


def track_item(track: dict[str, Any], site: str) -> Item:
    profile = (track.get('artist') or {}).get('profile') or {}
    artist = profile.get('display_name') or profile.get('handle') or 'someone'
    artwork = ((track.get('media') or {}).get('artwork') or {}).get('url')
    return Item(
        uri=track['record']['uri'],
        title=_cut(track['metadata']['title'], TITLE_MAX_CHARS),
        artist=_cut(artist, NAME_MAX_CHARS),
        url=f'{site}/track/{track["id"]}',
        artwork_url=artwork,
    )


def list_item(summary: dict[str, Any], site: str) -> Item:
    owner = (summary.get('owner') or {}).get('profile') or {}
    name = (summary.get('metadata') or {}).get('name') or f'untitled {summary["object"]}'
    artwork = ((summary.get('media') or {}).get('artwork') or {}).get('url')
    return Item(
        uri=summary['record']['uri'],
        title=_cut(name, TITLE_MAX_CHARS),
        artist=_cut(owner.get('display_name') or owner.get('handle') or 'someone', NAME_MAX_CHARS),
        url=list_url(site, summary['record']['uri'], summary['object']),
        artwork_url=artwork,
    )


def listable_list(summary: dict[str, Any], since: datetime) -> bool:
    created = (summary.get('metadata') or {}).get('created_at')
    metrics = summary.get('metrics') or {}
    return bool(created) and _parse(created) >= since and metrics.get('available_count', 0) > 0


def _names(items: tuple[Item, ...]) -> str:
    names: list[str] = []
    for item in items:
        if item.artist not in names:
            names.append(item.artist)
    if len(names) == 1:
        return names[0]
    if len(names) <= 3:
        return ', '.join(names[:-1]) + ' and ' + names[-1]
    rest = len(names) - 3
    return ', '.join(names[:3]) + f' and {rest} other{"s" if rest > 1 else ""}'


def root_text(digest: Digest) -> list[Segment]:
    count = len(digest.tracks)
    noun = 'track' if count == 1 else 'tracks'
    text = f'new on plyr.fm today: {count} {noun} from {_names(digest.tracks)}'
    if digest.lists and not digest.tracks:
        count = len(digest.lists)
        text = f'new on plyr.fm today: {count} album{"s" if count > 1 else ""} and playlist{"s" if count > 1 else ""}'
    return [Segment(_cut(text, MAX_CHARS))]


def _entry(item: Item, label: str) -> list[Segment]:
    return [Segment(f'{item.title} · {label}\n'), Segment(display(item.url), link=item.url)]


def _chunks(entries: list[list[Segment]], prefix: str = '') -> list[list[Segment]]:
    posts: list[list[Segment]] = []
    current: list[Segment] = [Segment(prefix)] if prefix else []
    started = False
    for entry in entries:
        candidate = current + ([Segment('\n')] if started else []) + entry
        if started and length(candidate) > MAX_CHARS:
            posts.append(current)
            current = list(entry)
        else:
            current = candidate
        started = True
    if started:
        posts.append(current)
    return posts


def replies(digest: Digest) -> list[list[Segment]]:
    """The thread under the root: every track with its link, then the lists."""
    posts = _chunks([_entry(item, item.artist) for item in digest.tracks])
    if digest.lists:
        entries = [
            _entry(item, f'{"album" if "/album/" in item.url else "playlist"} by {item.artist}')
            for item in digest.lists
        ]
        posts += _chunks(entries, prefix='new albums and playlists:\n')
    return posts


def alt_text(digest: Digest, date_label: str) -> str:
    lines = [f'new on plyr.fm, {date_label}:'] + [f'{item.title} by {item.artist}' for item in digest.tracks]
    return _cut_lines(lines, ALT_MAX_CHARS)


def _cut_lines(lines: list[str], limit: int) -> str:
    out: list[str] = []
    for line in lines:
        if len('\n'.join(out + [line])) > limit:
            out.append('and more')
            break
        out.append(line)
    return '\n'.join(out)
