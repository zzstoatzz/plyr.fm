# next docs

The docs site for plyr.fm after cutover: markdown in
[`src/content/docs`](src/content/docs), built with
[Starlight](https://starlight.astro.build) into a static site. Diagrams are
` ```mermaid ` blocks. Screenshots and clips live in
[`public/media`](public/media).

```sh
bun install --frozen-lockfile
bun run dev      # http://localhost:4321
bun run build    # static site in dist/
```

This folder has its own `bun.lock` and is not part of the `next/` workspace.

## screenshots and clips

[`web/scripts/docs-media.mjs`](../web/scripts/docs-media.mjs) takes every
image and clip in `public/media` from live plyr.fm (dark, 2x). The
signed-in ones use the dedicated live-check account and never upload anything.
Put `[docs-media]` in a commit message on a PR (or run the **next docs**
workflow by hand on a branch) to commit fresh media to that branch;
on a PR the workflow attaches the media and the built site as artifacts.

To add one, add a `shot(...)` or `clip(...)` call to the script, then refer to
`/media/{name}.png` or `/media/{name}.mp4` from a page.

## writing

Say less. If something isn't live for everyone, leave it out or say it's
limited. Never describe payments as more than they are: plyr.fm takes no
payments and handles no refunds.

## hosting

[`deploy-next-docs.yml`](../../.github/workflows/deploy-next-docs.yml) builds
the site and deploys it with [wisp.place](https://wisp.place) as plyr.fm's own
account: `dist/` goes to pds.plyr.fm as blobs under a `place.wisp.fs` record
(site `docs`). It runs on every merge to main that touches this folder, and a
PR deploys `docs-preview` (https://sites.wisp.place/plyr.fm/docs-preview/)
instead. It also keeps `docs.plyr.fm` claimed and mapped to the site; the
domain is verified through a TXT `_wisp.docs.plyr.fm` = plyr.fm's DID and a
CNAME to its `dns.wisp.place` target in Cloudflare (the job summary shows
both). Limits: 2,000 files, 100 MB a file.

Links to the docs, including the artist skill and helper under
`/agents/plyr-artist/`, use `https://docs.plyr.fm`, never the
`sites.wisp.place` address. Pages the old docs site had are kept as
`redirects` in [`astro.config.mjs`](astro.config.mjs).
