# plyr.fm in python

- [`plyrfm`](packages/plyrfm): SDK and CLI. reads plyr.fm's public XRPC
  methods; writes (upload, edit, delete, like, playlists, bio) go straight to
  your own PDS.
- [`plyrfm-mcp`](packages/plyrfm-mcp): a read-only MCP server for finding
  audio, hosted at `https://plyrfm.fastmcp.app/mcp`.

moved here from `zzstoatzz/plyr-python-client` (now archived) with its
history, when plyr.fm moved to next.

## develop

```sh
cd next/python
uv sync
uv run pytest            # offline; PLYR_LIVE=1 also reads the real api.plyr.fm
uv run ruff check && uv run ruff format --check && uv run ty check
```

CI: `.github/workflows/next-python.yml` (including a daily live read).

## release

both packages share one version, read from a `plyrfm-v*` git tag:

```sh
git tag plyrfm-v0.1.1 && git push origin plyrfm-v0.1.1
```

`.github/workflows/publish-plyrfm.yml` publishes both to PyPI (trusted
publishing).

## the hosted MCP

plyrfm.fastmcp.app runs on FastMCP Horizon, built from this folder on
`main`. Horizon's GitHub app can't see plyr.fm yet, so a merge doesn't
redeploy it on its own: deploy with the Horizon API key from the secrets
store. the server also serves agent skills (`skill://plyrfm-cli/SKILL.md`,
from `packages/plyrfm-mcp/src/plyrfm_mcp/skills/`).
