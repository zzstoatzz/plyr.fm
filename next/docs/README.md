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
image and clip in `public/media` from live next.plyr.fm (dark, 2x). The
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

## hosting (not set up yet)

The plan is [wisp.place](https://wisp.place): `dist/` is uploaded as blobs to
plyr.fm's own account on pds.plyr.fm with a `place.wisp.fs` record, and
docs.plyr.fm points at it. Its CLI deploys from CI with an app password. Limits:
2,000 files, 100 MB a file.
