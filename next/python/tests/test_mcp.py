from __future__ import annotations

from fastmcp import Client
from plyrfm_mcp.server import mcp


async def test_tools_are_read_only() -> None:
    async with Client(mcp) as client:
        tools = await client.list_tools()
    names = {t.name for t in tools}
    assert {
        "search",
        "get_track",
        "list_tracks",
        "top_tracks",
        "liked_tracks",
        "list_tags",
        "tracks_by_tag",
        "get_artist",
        "list_albums",
        "get_album",
        "list_playlists",
        "get_playlist",
    } <= names
    for tool in tools:
        assert tool.annotations and tool.annotations.read_only_hint, tool.name


async def test_guidance_mentions_no_tokens() -> None:
    async with Client(mcp) as client:
        text = (await client.read_resource("plyr://interfaces"))[0].text  # type: ignore[union-attr]
        upload = await client.get_prompt("upload_guide")
    assert "PLYR_TOKEN" not in text
    assert "PLYR_APP_PASSWORD" in text
    assert "never ask for the password" in upload.messages[0].content.text  # type: ignore[union-attr]
