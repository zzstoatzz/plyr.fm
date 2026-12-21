# artist agent helper

`plyr-artist`: a small command-line helper an artist's own agent runs to set up
their plyr.fm account (stores, support and buy links, who can listen). The agent
reads [skill/SKILL.md](skill/SKILL.md); artists read the docs page
[set up with your own agent](../docs/site/src/content/docs/agents.md).

- signs in as the artist with OAuth as a loopback client (`http://localhost?...`),
  asking only for `repo:fm.plyr.track`, `repo:fm.plyr.policy`, the audio space
  close grant and the settings `rpc:` grant. No permission set is published.
- every write goes through `@plyr/next-core` (the same code web and iOS use).
  who-can-listen changes print a dry run and need `--confirm`.
- the session lives in `~/.config/plyr-artist` (`PLYR_ARTIST_HOME` overrides).

`bun run check`, `bun run test`, `bun run build` (→ `dist/plyr-artist.mjs`). The
docs deploy builds it and serves it with the skill at `/agents/plyr-artist/`.
