"""Resource methods shared by the public client surface."""

from __future__ import annotations

import builtins
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, TypeVar

import anyio

from plyrfm._internal import collections, ops
from plyrfm._internal.core import AuthRequired, Op
from plyrfm._internal.private import PrivateTrack, Upload, listing
from plyrfm._internal.spaces import Space
from plyrfm._internal.types import (
    Artist,
    Collection,
    CollectionWithTracks,
    Page,
    Playback,
    Tag,
    Track,
    Written,
)

T = TypeVar("T")
Ref = str | int


if TYPE_CHECKING:
    from plyrfm.client import AsyncPlyrClient, PlyrClient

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

    def private(self, *, limit: int = 50, cursor: str | None = None) -> Page[PrivateTrack]:
        """One page from the owner's private media space."""
        space = Space.for_session(self._c._oauth)
        return self._c._run(listing(space, limit, cursor), private=True)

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
        private: bool = False,
        upload_key: str | None = None,
        duration: int | None = None,
    ) -> Written:
        """Set private=True with OAuth. Reuse upload_key to resume identical input."""
        if private:
            space = Space.for_session(self._c._oauth)
            prepare = partial(
                Upload.prepare,
                file,
                title,
                artist=artist
                if artist is not None
                else self._c._core.settings.handle or space.owner,
                album=album,
                tags=tags,
                image=image,
                description=description,
                duration=duration,
                key=upload_key,
            )
            with self._c._uploads:
                upload = prepare()
                return self._c._run(upload.write(space), private=True)
        if self._c._oauth is not None:
            raise AuthRequired("use private=True with a private session")
        if upload_key is not None or duration is not None:
            raise ValueError("upload_key and duration require private=True")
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

    async def private(self, *, limit: int = 50, cursor: str | None = None) -> Page[PrivateTrack]:
        """One page from the owner's private media space."""
        space = Space.for_session(self._c._oauth)
        return await self._c._run(listing(space, limit, cursor), private=True)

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
        private: bool = False,
        upload_key: str | None = None,
        duration: int | None = None,
    ) -> Written:
        """Set private=True with OAuth. Reuse upload_key to resume identical input."""
        if private:
            space = Space.for_session(self._c._oauth)
            prepare = partial(
                Upload.prepare,
                file,
                title,
                artist=artist
                if artist is not None
                else self._c._core.settings.handle or space.owner,
                album=album,
                tags=tags,
                image=image,
                description=description,
                duration=duration,
                key=upload_key,
            )
            async with self._c._uploads:
                upload = await anyio.to_thread.run_sync(prepare)
                return await self._c._run(upload.write(space), private=True)
        if self._c._oauth is not None:
            raise AuthRequired("use private=True with a private session")
        if upload_key is not None or duration is not None:
            raise ValueError("upload_key and duration require private=True")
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
