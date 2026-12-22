"""Whether an artist a recording check named is the uploader under another name.

MusicBrainz records which projects belong to which person, and which sites
are theirs. A link counts as proof only when it reaches the uploader's
account: MusicBrainz lists the domain that is their verified handle, or their
Bluesky profile. A name that merely looks alike is never enough, since anyone
can pick a display name here.

Anyone can edit MusicBrainz too, so a listing for an artist with a real
audience (by ListenBrainz's count), or one that shares its name with another
artist, goes to a person with what was found.
"""

import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.parse import urlsplit

import httpx

from .evidence import credited_to, slug
from .rules import Item

MUSICBRAINZ = 'https://musicbrainz.org'
LISTENBRAINZ = 'https://api.listenbrainz.org'
USER_AGENT = 'plyr.fm-moderation/0.1 (+https://plyr.fm)'
# MusicBrainz allows one request a second
SPACING = 1.1
TRIES = 5
# an artist with this many ListenBrainz listeners is worth faking a listing for
WELL_KNOWN = 1000
# people and namesakes read per name, artists looked up per item and per run
MOST_ENTRIES = 3
MOST_ARTISTS = 3
MOST_LOOKUPS = 15


@dataclass(frozen=True)
class Link:
    # the uploader's own account is tied to the artist and nothing casts doubt on it
    sure: bool
    evidence: str


class Deferred(Exception):
    """Not this run: it has looked up enough, or MusicBrainz stopped answering."""


class Aliases(Protocol):
    def links(self, item: Item) -> dict[str, Link]: ...


def names_account(url: str, handle: str | None, did: str) -> bool:
    """Whether a listed page is the uploader's: their handle's own domain, or
    their Bluesky profile. The index stores 'handle.invalid' for a handle
    that doesn't resolve back to the account, so what's here is verified."""
    parts = urlsplit(url.lower())
    host = (parts.hostname or '').removeprefix('www.')
    handle = (handle or '').lower()
    known = bool(handle) and handle != 'handle.invalid'
    if host == 'bsky.app':
        path = parts.path.strip('/').split('/')
        return len(path) >= 2 and path[0] == 'profile' and (path[1] == did.lower() or (known and path[1] == handle))
    return known and host == handle


def _current(entry: dict[str, Any]) -> list[dict[str, Any]]:
    return [r for r in entry.get('relations', []) if not r.get('ended')]


class MusicBrainz:
    def __init__(self, client: httpx.Client | None = None, sleep: Callable[[float], None] = time.sleep) -> None:
        self._client = client or httpx.Client(timeout=20, headers={'user-agent': USER_AGENT})
        self._sleep = sleep
        self._answers: dict[tuple[str, str], Any] = {}
        self._looked_up: set[str] = set()
        self._down = False

    def _get(self, path: str, **params: str) -> Any:
        key = (path, repr(sorted(params.items())))
        if key not in self._answers:
            if self._down:
                raise Deferred
            response = None
            for attempt in range(TRIES):
                self._sleep(SPACING * 2**attempt)
                try:
                    response = self._client.get(f'{MUSICBRAINZ}/ws/2/{path}', params={**params, 'fmt': 'json'})
                except httpx.TransportError:
                    continue
                # it answers 503 when it is busy, often
                if response.status_code != 503:
                    break
            if response is None or response.status_code == 503:
                # the moderators' messages wait on this run, so don't ask again in it
                self._down = True
                raise Deferred
            response.raise_for_status()
            self._answers[key] = response.json()
        return self._answers[key]

    def _listeners(self, mbid: str) -> int:
        response = self._client.post(f'{LISTENBRAINZ}/1/popularity/artist', json={'artist_mbids': [mbid]})
        response.raise_for_status()
        return max((row.get('total_user_count') or 0 for row in response.json()), default=0)

    def links(self, item: Item) -> dict[str, Link]:
        """What ties each artist the check heard to the uploader, by casefolded name."""
        artists = {h.artist.casefold(): h.artist for h in item.others()}
        if len(artists) > MOST_ARTISTS:
            return {}
        if len(self._looked_up | set(artists)) > MOST_LOOKUPS:
            raise Deferred
        self._looked_up |= set(artists)
        found = {key: self._link(name, item) for key, name in artists.items()}
        return {key: link for key, link in found.items() if link}

    def _link(self, name: str, item: Item) -> Link | None:
        phrase = name.replace('\\', ' ').replace('"', ' ')
        results = self._get('artist', query=f'artist:"{phrase}"', limit='25').get('artists', [])
        same_name = [a for a in results if slug(a['name']) == slug(name)] if slug(name) else []
        maybe = None
        for artist in same_name[:MOST_ENTRIES]:
            entry = self._get(f'artist/{artist["id"]}', inc='artist-rels url-rels')
            people = [r['artist'] for r in _current(entry) if r['type'] == 'is person' and r.get('artist')]
            for who in [entry, *people[:MOST_ENTRIES]]:
                listing = entry if who is entry else self._get(f'artist/{who["id"]}', inc='artist-rels url-rels')
                claim = (
                    f'MusicBrainz lists {name}'
                    + ('' if who is entry else f' as a project of {who["name"]}')
                    + f' ({MUSICBRAINZ}/artist/{artist["id"]})'
                )
                pages = [r['url']['resource'] for r in _current(listing) if r.get('url')]
                page = next((p for p in pages if names_account(p, item.owner_handle, item.owner)), None)
                if page:
                    claim += f' with {page}, this account'
                    if len(same_name) > 1:
                        return Link(False, f'{claim}, but {len(same_name)} artists there share that name')
                    listeners = self._listeners(artist['id'])
                    if listeners >= WELL_KNOWN:
                        return Link(False, f'{claim}, but {listeners:,} people listen to {name} and anyone can edit it')
                    return Link(True, claim)
                if who is not entry and credited_to(who['name'], item.artist_name, item.owner_name, item.owner_handle):
                    maybe = maybe or Link(False, f'{claim}, but nothing there names this account')
        return maybe
