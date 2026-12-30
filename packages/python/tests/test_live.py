"""the real plyr.fm. CI runs these (PLYR_LIVE=1); the reads catch the appview's
JSON drifting away from the SDK's models, and one upload runs as the check account."""

from __future__ import annotations

import hashlib
import os
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path

import httpx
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


@pytest.mark.skipif(not os.environ.get("LIVE_CHECK_PASSWORD"), reason="needs the check account")
def test_a_flac_goes_to_the_pds_and_plays(tmp_path: Path) -> None:
    song = tmp_path / "check.flac"
    tone = ["-f", "lavfi", "-i", "sine=frequency=330:duration=3"]
    subprocess.run(["ffmpeg", "-v", "error", *tone, str(song)], check=True)
    pds = os.environ["LIVE_CHECK_PDS"].rstrip("/")
    with PlyrClient(
        handle=os.environ["LIVE_CHECK_HANDLE"],
        app_password=os.environ["LIVE_CHECK_PASSWORD"],
        pds_url=pds,
    ) as me:
        title = f"live flac check {datetime.now(UTC).isoformat(timespec='seconds')}"
        did = me.me().did
        written = me.tracks.upload(song, title)
        try:
            where = {"repo": did, "collection": "fm.plyr.track", "rkey": written.uri.split("/")[-1]}
            record = httpx.get(f"{pds}/xrpc/com.atproto.repo.getRecord", params=where).json()
            blob = {"did": did, "cid": record["value"]["audioBlob"]["ref"]["$link"]}
            kept = httpx.get(f"{pds}/xrpc/com.atproto.sync.getBlob", params=blob)
            assert (
                hashlib.sha256(kept.content).digest() == hashlib.sha256(song.read_bytes()).digest()
            )
            for _ in range(20):
                played = httpx.get(record["value"]["audioUrl"])
                if played.is_success:
                    break
                time.sleep(2)
            assert played.is_success
            assert played.headers["content-type"] == "audio/mpeg"
        finally:
            me.tracks.delete(written.uri)


async def test_mcp_tools_live() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("list_tracks", {"limit": 2})
        assert result.structured_content["data"]
        assert "next_cursor" in result.structured_content
        hits = await client.call_tool("search", {"query": "plyr", "limit": 3})
        assert not hits.is_error
