"""plyr.fm MCP server: read-only discovery over plyr.fm's public XRPC reads."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from typing import Annotated, Literal

from fastmcp import FastMCP
from fastmcp.skills.provider import SkillsDirectoryProvider
from plyrfm import (
    Artist,
    AsyncPlyrClient,
    Collection,
    CollectionWithTracks,
    Page,
    SearchHit,
    Settings,
    Tag,
    Track,
)
from pydantic import Field

DOCS = "https://docs.plyr.fm"

mcp = FastMCP(
    "plyr.fm",
    instructions="""Find audio on plyr.fm: search, browse tags, open a track,
an artist, an album or a playlist, see what someone liked.
Search is lexical: a title match says nothing about how a track sounds; read
its tags and description before describing it. Share a track's `url`
(https://plyr.fm/track/{id}); it opens the listening page. Nothing here plays
audio or changes anyone's library. For uploads, edits, likes and playlists,
load the `plyrfm-cli` skill and point people at the `plyrfm` CLI.
Everything here is public; no sign-in, and never ask anyone for a password.""",
)

# agent skills (SEP-2640): skill://plyrfm-cli/SKILL.md etc., also listed via skills/list
mcp.add_provider(SkillsDirectoryProvider(Path(__file__).parent / "skills"))

READ_ONLY = {
    "readOnlyHint": True,
    "destructiveHint": False,
    "idempotentHint": True,
    "openWorldHint": True,
}

Limit = Annotated[int, Field(ge=1, le=100)]
Cursor = Annotated[str | None, Field(description="next_cursor from the previous page")]


def _agent() -> str:
    try:
        return f"plyrfm-mcp/{version('plyrfm-mcp')}"
    except PackageNotFoundError:
        return "plyrfm-mcp"


@asynccontextmanager
async def plyr() -> AsyncGenerator[AsyncPlyrClient]:
    # public reads only: the hosted server never signs in as anyone
    public = Settings(handle=None, app_password=None)
    async with AsyncPlyrClient(settings=public, user_agent=_agent()) as client:
        yield client


# -- tracks ------------------------------------------------------------------


@mcp.tool(annotations=READ_ONLY)
async def search(
    query: str,
    limit: Limit = 20,
    types: list[Literal["track", "artist", "album", "playlist"]] | None = None,
) -> list[SearchHit]:
    """search tracks, artists, albums and playlists by name."""
    async with plyr() as client:
        return await client.search(query, limit=limit, types=list(types) if types else None)


@mcp.tool(annotations=READ_ONLY)
async def get_track(track: str) -> Track:
    """one track, by plyr.fm id (trk_...), plyr.fm link, AT URI, or old numeric id."""
    async with plyr() as client:
        return await client.tracks.get(track)


@mcp.tool(annotations=READ_ONLY)
async def list_tracks(
    limit: Limit = 20,
    artist: Annotated[str | None, Field(description="handle or DID")] = None,
    tags: list[str] | None = None,
    cursor: Cursor = None,
) -> Page[Track]:
    """public tracks, newest first, optionally one artist's or with tags."""
    async with plyr() as client:
        return await client.tracks.list(limit=limit, artist=artist, tags=tags, cursor=cursor)


@mcp.tool(annotations=READ_ONLY)
async def top_tracks(
    period: Literal["day", "week", "month", "all_time"] = "week",
    limit: Annotated[int, Field(ge=1, le=50)] = 10,
) -> list[Track]:
    """the most liked tracks over a period."""
    async with plyr() as client:
        return await client.tracks.top(period=period, limit=limit)


@mcp.tool(annotations=READ_ONLY)
async def liked_tracks(
    actor: Annotated[str, Field(description="handle or DID")],
    limit: Limit = 20,
    cursor: Cursor = None,
) -> Page[Track]:
    """tracks someone liked, newest first. likes are public."""
    async with plyr() as client:
        return await client.tracks.liked(actor, limit=limit, cursor=cursor)


@mcp.tool(annotations=READ_ONLY)
async def list_tags(limit: Limit = 20, cursor: Cursor = None) -> Page[Tag]:
    """tags on public tracks, most used first."""
    async with plyr() as client:
        return await client.tags.list(limit=limit, cursor=cursor)


@mcp.tool(annotations=READ_ONLY)
async def tracks_by_tag(tag: str, limit: Limit = 20, cursor: Cursor = None) -> Page[Track]:
    """public tracks with an exact tag."""
    async with plyr() as client:
        return await client.tags.tracks(tag, limit=limit, cursor=cursor)


# -- artists, albums, playlists ----------------------------------------------


@mcp.tool(annotations=READ_ONLY)
async def get_artist(actor: Annotated[str, Field(description="handle or DID")]) -> Artist:
    """an artist's profile and support link."""
    async with plyr() as client:
        return await client.artists.get(actor)


@mcp.tool(annotations=READ_ONLY)
async def list_albums(
    artist: Annotated[str, Field(description="handle or DID")],
    limit: Limit = 20,
    cursor: Cursor = None,
) -> Page[Collection]:
    """an artist's albums, newest first."""
    async with plyr() as client:
        return await client.albums.list(artist, limit=limit, cursor=cursor)


@mcp.tool(annotations=READ_ONLY)
async def get_album(
    album: Annotated[str, Field(description="alb_ id, link or AT URI")],
) -> CollectionWithTracks:
    """an album and its tracks, in order."""
    async with plyr() as client:
        return await client.albums.get(album)


@mcp.tool(annotations=READ_ONLY)
async def list_playlists(
    owner: Annotated[str | None, Field(description="handle or DID")] = None,
    limit: Limit = 20,
    cursor: Cursor = None,
) -> Page[Collection]:
    """playlists, newest first, optionally one person's."""
    async with plyr() as client:
        return await client.playlists.list(owner, limit=limit, cursor=cursor)


@mcp.tool(annotations=READ_ONLY)
async def get_playlist(
    playlist: Annotated[str, Field(description="pls_ id, link or AT URI")],
) -> CollectionWithTracks:
    """a playlist and its tracks, in order."""
    async with plyr() as client:
        return await client.playlists.get(playlist)


# -- guidance ----------------------------------------------------------------


@mcp.resource("plyr://interfaces")
def interfaces() -> str:
    """which plyr.fm interface fits which job."""
    return f"""This MCP: finding and reading public tracks, artists, albums, playlists, likes.
The `plyrfm` CLI and python SDK (`uv add plyrfm`): the same reads, plus writes
to your own account: upload, edit, delete, like, playlists, bio. Writes sign in
to the person's own PDS with PLYR_HANDLE and PLYR_APP_PASSWORD (an app password
they make in their PDS's settings); they set those themselves, never in chat.
XRPC: everything else, any language: https://api.plyr.fm/xrpc/fm.plyr.unspecced.*
Docs: {DOCS}/developers/
A search hit is a summary; get_track has the details. Neither proves anything
was played. Respect who can listen and the artist's download choice."""


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
