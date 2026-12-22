"""public reads against the real api.plyr.fm. CI runs these (PLYR_LIVE=1);
they catch the appview's JSON drifting away from the SDK's models."""

from __future__ import annotations

import os

import pytest
from fastmcp import Client
from plyrfm import PlyrClient, Settings
from plyrfm_mcp.server import mcp

pytestmark = pytest.mark.skipif(not os.environ.get("PLYR_LIVE"), reason="set PLYR_LIVE=1")


@pytest.fixture
def plyr() -> PlyrClient:
    return PlyrClient(settings=Settings(handle=None, app_password=None))


def test_catalog_reads(plyr: PlyrClient) -> None:
    page = plyr.tracks.list(limit=3)
    assert len(page) > 0
    first = page[0]
    assert first.id.startswith("trk_")
    again = plyr.tracks.get(first.url)
    assert again.uri == first.uri
    artist = plyr.artists.get(first.artist.did)
    assert artist.did == first.artist.did
    assert plyr.tracks.list(limit=2, artist=artist.handle).data
    assert plyr.tracks.top(period="all_time", limit=3)
    tags = plyr.tags.list(limit=3)
    assert tags.data
    assert plyr.tags.tracks(tags[0].name, limit=2).data
    assert plyr.search(first.title.split()[0], limit=5)


def test_lists_and_likes(plyr: PlyrClient) -> None:
    playlists = plyr.playlists.list(limit=3)
    if playlists.data:
        detail = plyr.playlists.get(playlists[0].id)
        assert detail.uri == playlists[0].uri
    liked = plyr.tracks.liked("plyr.fm", limit=2)
    assert isinstance(liked.data, list)


def test_playback_answers(plyr: PlyrClient) -> None:
    track = plyr.tracks.list(limit=1)[0]
    assert plyr.tracks.playback(track.id).availability.status


async def test_mcp_tools_live() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("list_tracks", {"limit": 2})
        assert result.structured_content["data"]
        assert "next_cursor" in result.structured_content
        hits = await client.call_tool("search", {"query": "plyr", "limit": 3})
        assert not hits.is_error
