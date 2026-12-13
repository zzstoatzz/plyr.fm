# plyrfm-mcp

a read-only MCP server for finding audio on [plyr.fm](https://plyr.fm):
search, tags, tracks, artists, albums, playlists and anyone's likes. it can't
play audio or change anyone's library, and it never signs in.

```bash
claude mcp add --transport http plyr-fm https://plyrfm.fastmcp.app/mcp
# or run it locally
claude mcp add plyr-fm -- uvx plyrfm-mcp
```

for uploads, edits, likes and playlists, use the
[`plyrfm` CLI](../plyrfm) (the `upload_guide` prompt walks through it).
