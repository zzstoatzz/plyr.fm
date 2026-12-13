"""sync and async clients for plyr.fm.

reads need nothing. writes (upload, edit, delete, like, playlists, bio) sign
in to your own PDS with PLYR_HANDLE and PLYR_APP_PASSWORD and write records
there; plyr.fm picks them up from the network within seconds.
"""

from __future__ import annotations

import builtins
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from types import TracebackType
from typing import Any, Self, TypeVar

import httpx

from plyrfm._internal import collections, ops
from plyrfm._internal.config import Settings
from plyrfm._internal.core import Core, Op
from plyrfm._internal.types import (
    Artist,
    Collection,
    CollectionWithTracks,
    Page,
    Playback,
    SearchHit,
    Session,
    Tag,
    Track,
    Written,
)

T = TypeVar("T")
Ref = str | int


def _user_agent(user_agent: str | None) -> str:
    if user_agent:
        return user_agent
    try:
        return f"plyrfm-python/{version('plyrfm')}"
    except PackageNotFoundError:
        return "plyrfm-python"


def _settings(
    settings: Settings | None,
    api_url: str | None,
    handle: str | None,
    app_password: str | None,
    pds_url: str | None,
) -> Settings:
    base = settings or Settings()
    update: dict[str, Any] = {}
    if api_url:
        update["api_url"] = api_url
    if handle:
        update["handle"] = handle
    if app_password:
        from pydantic import SecretStr

        update["app_password"] = SecretStr(app_password)
    if pds_url:
        update["pds_url"] = pds_url
    return base.model_copy(update=update) if update else base


# -- sync --------------------------------------------------------------------


class _Sync:
    def __init__(self, client: PlyrClient) -> None:
        self._c = client

    def _run(self, op: Op[T]) -> T:
        return self._c._run(op)


class Tracks(_Sync):
    def get(self, track: Ref) -> Track:
        """a track by plyr.fm id, link, AT URI, or old numeric id."""
        return self._run(ops.get_track(self._c._core, track))

    def list(
        self,
        *,
        limit: int = 50,
        cursor: str | None = None,
        artist: str | None = None,
        tags: builtins.list[str] | None = None,
    ) -> Page[Track]:
        """public tracks, newest first; narrow by artist (handle/DID) or tags."""
        return self._run(
            ops.list_tracks(self._c._core, limit=limit, cursor=cursor, artist=artist, tags=tags)
        )

    def my(self, *, limit: int = 50, cursor: str | None = None) -> Page[Track]:
        return self._run(ops.my_tracks(self._c._core, limit=limit, cursor=cursor))

    def liked(
        self, actor: str | None = None, *, limit: int = 50, cursor: str | None = None
    ) -> Page[Track]:
        """tracks someone liked (you, when signed in and no actor is given)."""
        return self._run(ops.liked_tracks(self._c._core, actor, limit=limit, cursor=cursor))

    def top(self, *, period: str = "week", limit: int = 10) -> builtins.list[Track]:
        return self._run(ops.top_tracks(self._c._core, period=period, limit=limit))

    def playback(self, track: Ref) -> Playback:
        return self._run(ops.playback(self._c._core, track))

    def download(self, track: Ref, dest: str | Path | None = None) -> Path:
        return self._run(ops.download(self._c._core, track, Path(dest) if dest else None))

    def upload(
        self,
        file: str | Path,
        title: str,
        *,
        album: str | None = None,
        description: str | None = None,
        tags: builtins.list[str] | None = None,
        image: str | Path | None = None,
        artist: str | None = None,
    ) -> Written:
        return self._run(
            ops.upload(
                self._c._core,
                file,
                title,
                album=album,
                description=description,
                tags=tags,
                image=image,
                artist=artist,
            )
        )

    def update(
        self,
        track: Ref,
        *,
        title: str | None = None,
        album: str | None = None,
        description: str | None = None,
        tags: builtins.list[str] | None = None,
    ) -> Written:
        return self._run(
            ops.update_track(
                self._c._core, track, title=title, album=album, description=description, tags=tags
            )
        )

    def delete(self, track: Ref) -> None:
        self._run(ops.delete_track(self._c._core, track))

    def like(self, track: Ref) -> None:
        self._run(ops.like(self._c._core, track))

    def unlike(self, track: Ref) -> None:
        self._run(ops.unlike(self._c._core, track))


class Playlists(_Sync):
    def list(
        self, owner: str | None = None, *, limit: int = 20, cursor: str | None = None
    ) -> Page[Collection]:
        return self._run(
            collections.list_playlists(self._c._core, owner, limit=limit, cursor=cursor)
        )

    def my(self, *, limit: int = 20, cursor: str | None = None) -> Page[Collection]:
        return self._run(collections.my_playlists(self._c._core, limit=limit, cursor=cursor))

    def get(self, playlist: str) -> CollectionWithTracks:
        return self._run(collections.get_playlist(self._c._core, playlist))

    def create(self, name: str, tracks: builtins.list[Ref] | None = None) -> Written:
        return self._run(collections.create_playlist(self._c._core, name, tracks))

    def add_track(self, playlist: str, track: Ref) -> Written:
        return self._run(collections.add_to_playlist(self._c._core, playlist, track))

    def remove_track(self, playlist: str, track: Ref) -> Written:
        return self._run(collections.remove_from_playlist(self._c._core, playlist, track))

    def rename(self, playlist: str, name: str) -> Written:
        return self._run(collections.rename_playlist(self._c._core, playlist, name))

    def delete(self, playlist: str) -> None:
        self._run(collections.delete_playlist(self._c._core, playlist))


class Albums(_Sync):
    def list(self, artist: str, *, limit: int = 20, cursor: str | None = None) -> Page[Collection]:
        return self._run(collections.list_albums(self._c._core, artist, limit=limit, cursor=cursor))

    def get(self, album: str) -> CollectionWithTracks:
        return self._run(collections.get_album(self._c._core, album))


class Tags(_Sync):
    def list(self, *, limit: int = 20, cursor: str | None = None) -> Page[Tag]:
        return self._run(ops.list_tags(self._c._core, limit=limit, cursor=cursor))

    def tracks(self, tag: str, *, limit: int = 50, cursor: str | None = None) -> Page[Track]:
        return self._run(ops.list_tracks(self._c._core, limit=limit, cursor=cursor, tags=[tag]))


class Artists(_Sync):
    def get(self, actor: str) -> Artist:
        return self._run(ops.get_artist(self._c._core, actor))

    def update_bio(self, bio: str) -> None:
        self._run(ops.update_bio(self._c._core, bio))


class PlyrClient:
    """plyr.fm, synchronously.

    >>> client = PlyrClient()
    >>> for track in client.tracks.list(limit=5):
    ...     print(track.title, track.url)
    """

    def __init__(
        self,
        *,
        handle: str | None = None,
        app_password: str | None = None,
        api_url: str | None = None,
        pds_url: str | None = None,
        settings: Settings | None = None,
        user_agent: str | None = None,
        timeout: float = 60.0,
        http: httpx.Client | None = None,
    ) -> None:
        cfg = _settings(settings, api_url, handle, app_password, pds_url)
        self._core = Core(cfg, _user_agent(user_agent))
        self._http = http or httpx.Client(timeout=timeout, follow_redirects=True)
        self.tracks = Tracks(self)
        self.playlists = Playlists(self)
        self.albums = Albums(self)
        self.tags = Tags(self)
        self.artists = Artists(self)

    def _run(self, op: Op[T]) -> T:
        try:
            request = next(op)
            while True:
                try:
                    response = self._http.send(request)
                except httpx.HTTPError as exc:
                    request = op.throw(exc)
                else:
                    request = op.send(response)
        except StopIteration as done:
            return done.value

    def search(
        self, q: str, *, limit: int = 20, types: builtins.list[str] | None = None
    ) -> builtins.list[SearchHit]:
        """tracks, artists, albums and playlists matching q."""
        return self._run(ops.search(self._core, q, limit=limit, types=types))

    def me(self) -> Session:
        """sign in and say who you are."""
        return self._run(ops.me(self._core))

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.close()


# -- async -------------------------------------------------------------------


class _Async:
    def __init__(self, client: AsyncPlyrClient) -> None:
        self._c = client

    async def _run(self, op: Op[T]) -> T:
        return await self._c._run(op)


class AsyncTracks(_Async):
    async def get(self, track: Ref) -> Track:
        return await self._run(ops.get_track(self._c._core, track))

    async def list(
        self,
        *,
        limit: int = 50,
        cursor: str | None = None,
        artist: str | None = None,
        tags: builtins.list[str] | None = None,
    ) -> Page[Track]:
        return await self._run(
            ops.list_tracks(self._c._core, limit=limit, cursor=cursor, artist=artist, tags=tags)
        )

    async def my(self, *, limit: int = 50, cursor: str | None = None) -> Page[Track]:
        return await self._run(ops.my_tracks(self._c._core, limit=limit, cursor=cursor))

    async def liked(
        self, actor: str | None = None, *, limit: int = 50, cursor: str | None = None
    ) -> Page[Track]:
        return await self._run(ops.liked_tracks(self._c._core, actor, limit=limit, cursor=cursor))

    async def top(self, *, period: str = "week", limit: int = 10) -> builtins.list[Track]:
        return await self._run(ops.top_tracks(self._c._core, period=period, limit=limit))

    async def playback(self, track: Ref) -> Playback:
        return await self._run(ops.playback(self._c._core, track))

    async def download(self, track: Ref, dest: str | Path | None = None) -> Path:
        return await self._run(ops.download(self._c._core, track, Path(dest) if dest else None))

    async def upload(
        self,
        file: str | Path,
        title: str,
        *,
        album: str | None = None,
        description: str | None = None,
        tags: builtins.list[str] | None = None,
        image: str | Path | None = None,
        artist: str | None = None,
    ) -> Written:
        return await self._run(
            ops.upload(
                self._c._core,
                file,
                title,
                album=album,
                description=description,
                tags=tags,
                image=image,
                artist=artist,
            )
        )

    async def update(
        self,
        track: Ref,
        *,
        title: str | None = None,
        album: str | None = None,
        description: str | None = None,
        tags: builtins.list[str] | None = None,
    ) -> Written:
        return await self._run(
            ops.update_track(
                self._c._core, track, title=title, album=album, description=description, tags=tags
            )
        )

    async def delete(self, track: Ref) -> None:
        await self._run(ops.delete_track(self._c._core, track))

    async def like(self, track: Ref) -> None:
        await self._run(ops.like(self._c._core, track))

    async def unlike(self, track: Ref) -> None:
        await self._run(ops.unlike(self._c._core, track))


class AsyncPlaylists(_Async):
    async def list(
        self, owner: str | None = None, *, limit: int = 20, cursor: str | None = None
    ) -> Page[Collection]:
        return await self._run(
            collections.list_playlists(self._c._core, owner, limit=limit, cursor=cursor)
        )

    async def my(self, *, limit: int = 20, cursor: str | None = None) -> Page[Collection]:
        return await self._run(collections.my_playlists(self._c._core, limit=limit, cursor=cursor))

    async def get(self, playlist: str) -> CollectionWithTracks:
        return await self._run(collections.get_playlist(self._c._core, playlist))

    async def create(self, name: str, tracks: builtins.list[Ref] | None = None) -> Written:
        return await self._run(collections.create_playlist(self._c._core, name, tracks))

    async def add_track(self, playlist: str, track: Ref) -> Written:
        return await self._run(collections.add_to_playlist(self._c._core, playlist, track))

    async def remove_track(self, playlist: str, track: Ref) -> Written:
        return await self._run(collections.remove_from_playlist(self._c._core, playlist, track))

    async def rename(self, playlist: str, name: str) -> Written:
        return await self._run(collections.rename_playlist(self._c._core, playlist, name))

    async def delete(self, playlist: str) -> None:
        await self._run(collections.delete_playlist(self._c._core, playlist))


class AsyncAlbums(_Async):
    async def list(
        self, artist: str, *, limit: int = 20, cursor: str | None = None
    ) -> Page[Collection]:
        return await self._run(
            collections.list_albums(self._c._core, artist, limit=limit, cursor=cursor)
        )

    async def get(self, album: str) -> CollectionWithTracks:
        return await self._run(collections.get_album(self._c._core, album))


class AsyncTags(_Async):
    async def list(self, *, limit: int = 20, cursor: str | None = None) -> Page[Tag]:
        return await self._run(ops.list_tags(self._c._core, limit=limit, cursor=cursor))

    async def tracks(self, tag: str, *, limit: int = 50, cursor: str | None = None) -> Page[Track]:
        return await self._run(
            ops.list_tracks(self._c._core, limit=limit, cursor=cursor, tags=[tag])
        )


class AsyncArtists(_Async):
    async def get(self, actor: str) -> Artist:
        return await self._run(ops.get_artist(self._c._core, actor))

    async def update_bio(self, bio: str) -> None:
        await self._run(ops.update_bio(self._c._core, bio))


class AsyncPlyrClient:
    """plyr.fm, asynchronously. same surface as PlyrClient, awaited."""

    def __init__(
        self,
        *,
        handle: str | None = None,
        app_password: str | None = None,
        api_url: str | None = None,
        pds_url: str | None = None,
        settings: Settings | None = None,
        user_agent: str | None = None,
        timeout: float = 60.0,
        http: httpx.AsyncClient | None = None,
    ) -> None:
        cfg = _settings(settings, api_url, handle, app_password, pds_url)
        self._core = Core(cfg, _user_agent(user_agent))
        self._http = http or httpx.AsyncClient(timeout=timeout, follow_redirects=True)
        self.tracks = AsyncTracks(self)
        self.playlists = AsyncPlaylists(self)
        self.albums = AsyncAlbums(self)
        self.tags = AsyncTags(self)
        self.artists = AsyncArtists(self)

    async def _run(self, op: Op[T]) -> T:
        try:
            request = next(op)
            while True:
                try:
                    response = await self._http.send(request)
                except httpx.HTTPError as exc:
                    request = op.throw(exc)
                else:
                    request = op.send(response)
        except StopIteration as done:
            return done.value

    async def search(
        self, q: str, *, limit: int = 20, types: builtins.list[str] | None = None
    ) -> builtins.list[SearchHit]:
        return await self._run(ops.search(self._core, q, limit=limit, types=types))

    async def me(self) -> Session:
        return await self._run(ops.me(self._core))

    async def close(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.close()
