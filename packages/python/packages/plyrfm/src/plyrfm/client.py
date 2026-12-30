"""sync and async clients for plyr.fm.

reads need nothing. writes (upload, edit, delete, like, playlists, bio) sign
in to your own PDS with PLYR_HANDLE and PLYR_APP_PASSWORD and write records
there; plyr.fm picks them up from the network within seconds.
"""

from __future__ import annotations

import builtins
import time
from collections.abc import AsyncGenerator, Callable, Generator
from contextlib import asynccontextmanager, contextmanager
from importlib.metadata import PackageNotFoundError, version
from threading import BoundedSemaphore
from types import TracebackType
from typing import Any, Self, TypeVar

import anyio
import httpx
from atproto_oauth import AsyncOAuthClient, AsyncOAuthSession, OAuthClient, OAuthSession
from pydantic import SecretStr

from plyrfm._internal import ops
from plyrfm._internal.config import Settings
from plyrfm._internal.core import WAIT, Core, Op
from plyrfm._internal.spaces import READ_SCOPE, WRITE_SCOPE
from plyrfm._internal.types import (
    SearchHit,
    Session,
)
from plyrfm.resources import (
    Albums,
    Artists,
    AsyncAlbums,
    AsyncArtists,
    AsyncPlaylists,
    AsyncTags,
    AsyncTracks,
    Playlists,
    Tags,
    Tracks,
)

T = TypeVar("T")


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
        update["app_password"] = SecretStr(app_password)
    if pds_url:
        update["pds_url"] = pds_url
    return base.model_copy(update=update) if update else base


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
        oauth: OAuthSession | None = None,
        max_uploads: int = 2,
    ) -> None:
        cfg = _settings(settings, api_url, handle, app_password, pds_url)
        if max_uploads < 1:
            raise ValueError("max_uploads must be positive")
        if oauth is not None:
            if handle is not None and handle != oauth.did:
                raise ValueError("pass only the OAuth session or its matching DID")
            cfg = cfg.model_copy(update={"app_password": None, "handle": oauth.did})
        self._core = Core(cfg, _user_agent(user_agent))
        self._http = http or httpx.Client(timeout=timeout, follow_redirects=True)
        self._oauth = oauth
        self._uploads = BoundedSemaphore(max_uploads)
        self.tracks = Tracks(self)
        self.playlists = Playlists(self)
        self.albums = Albums(self)
        self.tags = Tags(self)
        self.artists = Artists(self)

    @classmethod
    @contextmanager
    def authorize(
        cls,
        handle: str,
        *,
        write: bool = False,
        open_url: Callable[[str], object] | None = None,
        max_uploads: int = 2,
    ) -> Generator[Self, None]:
        """Open a browser for owner-only access. Credentials stay in memory."""
        oauth = OAuthClient.loopback(scope=WRITE_SCOPE if write else READ_SCOPE)
        try:
            session = oauth.login_with_browser(handle.removeprefix("@"), open_url=open_url)
            with cls(oauth=session, max_uploads=max_uploads) as client:
                client._core.settings.handle = handle.removeprefix("@")
                yield client
        finally:
            oauth.close()

    def _run(self, op: Op[T], *, private: bool = False) -> T:
        try:
            request = next(op)
            while True:
                if wait := request.extensions.get(WAIT):
                    time.sleep(wait)
                try:
                    if private:
                        assert self._oauth is not None
                        response = self._http.send(
                            request, auth=self._oauth.httpx_auth, follow_redirects=False
                        )
                    else:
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
        if self._oauth:
            return Session(
                did=self._oauth.did,
                handle=self._core.settings.handle or self._oauth.did,
                pds=self._oauth.pds_endpoint,
            )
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
        oauth: AsyncOAuthSession | None = None,
        max_uploads: int = 2,
    ) -> None:
        cfg = _settings(settings, api_url, handle, app_password, pds_url)
        if max_uploads < 1:
            raise ValueError("max_uploads must be positive")
        if oauth is not None:
            if handle is not None and handle != oauth.did:
                raise ValueError("pass only the OAuth session or its matching DID")
            cfg = cfg.model_copy(update={"app_password": None, "handle": oauth.did})
        self._core = Core(cfg, _user_agent(user_agent))
        self._http = http or httpx.AsyncClient(timeout=timeout, follow_redirects=True)
        self._oauth = oauth
        self._uploads = anyio.Semaphore(max_uploads)
        self.tracks = AsyncTracks(self)
        self.playlists = AsyncPlaylists(self)
        self.albums = AsyncAlbums(self)
        self.tags = AsyncTags(self)
        self.artists = AsyncArtists(self)

    @classmethod
    @asynccontextmanager
    async def authorize(
        cls,
        handle: str,
        *,
        write: bool = False,
        open_url: Callable[[str], object] | None = None,
        max_uploads: int = 2,
    ) -> AsyncGenerator[Self, None]:
        """Open a browser for owner-only access. Credentials stay in memory."""
        oauth = AsyncOAuthClient.loopback(scope=WRITE_SCOPE if write else READ_SCOPE)
        try:
            session = await oauth.login_with_browser(handle.removeprefix("@"), open_url=open_url)
            async with cls(oauth=session, max_uploads=max_uploads) as client:
                client._core.settings.handle = handle.removeprefix("@")
                yield client
        finally:
            await oauth.close()

    async def _run(self, op: Op[T], *, private: bool = False) -> T:
        try:
            request = next(op)
            while True:
                if wait := request.extensions.get(WAIT):
                    await anyio.sleep(wait)
                try:
                    if private:
                        assert self._oauth is not None
                        response = await self._http.send(
                            request, auth=self._oauth.httpx_auth, follow_redirects=False
                        )
                    else:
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
        if self._oauth:
            return Session(
                did=self._oauth.did,
                handle=self._core.settings.handle or self._oauth.did,
                pds=self._oauth.pds_endpoint,
            )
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
