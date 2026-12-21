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
    assert "PLYR_TOKEN" not in text
    assert "PLYR_APP_PASSWORD" in text


async def test_cli_skill_is_served() -> None:
    async with Client(mcp) as client:
        uris = {str(r.uri) for r in await client.list_resources()}
        assert "skill://plyrfm-cli/SKILL.md" in uris
        skill = (await client.read_resource("skill://plyrfm-cli/SKILL.md"))[0].text  # type: ignore[union-attr]
    assert skill.startswith("---\nname: plyrfm-cli")
    assert "never ask for the password" in skill
    assert "PLYR_TOKEN" not in skill


async def test_list_tools_hand_back_the_next_cursor() -> None:
    async with Client(mcp) as client:
        tools = {t.name: t for t in await client.list_tools()}
    for name in (
        "list_tracks",
        "liked_tracks",
        "list_tags",
        "tracks_by_tag",
        "list_albums",
        "list_playlists",
    ):
        tool = tools[name]
        assert "cursor" in tool.input_schema["properties"], name
        assert tool.output_schema and "next_cursor" in str(tool.output_schema), name
