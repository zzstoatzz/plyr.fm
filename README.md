<a href="https://plyr.fm"><img src="docs/logo.svg" width="96" height="96" alt="plyr.fm" /></a>

# [plyr.fm](https://plyr.fm)

an audio app on [AT Protocol](https://atproto.com). play and share tracks, albums and playlists, tune in to radio, or listen together in a jam. sign in with the account you use for [Bluesky](https://bsky.app), or just press play.

[listen](https://plyr.fm) · [share your audio](https://docs.plyr.fm/artists/) · [build on it](https://docs.plyr.fm/developers/) · [hear the dev notes](https://plyr.fm/u/plyr.fm)

## use

the public API needs no key:

```sh
curl 'https://api.plyr.fm/xrpc/fm.plyr.unspecced.getTopTracks?period=week&limit=5'
```

there is also a [CLI and Python SDK](https://docs.plyr.fm/developers/python/):

```sh
uvx plyrfm tracks top --period month
```

agents can start at [llms.txt](https://plyr.fm/llms.txt).

## develop

needs [Bun](https://bun.sh) and [Node.js](https://nodejs.org) 22. the API also needs [Zig](https://ziglang.org), [uv](https://docs.astral.sh/uv/) and [just](https://just.systems).

```sh
cd next
bun install --frozen-lockfile
(cd web && bun run dev)                     # the site at http://127.0.0.1:5174
(cd app && bun run ios)                     # the iOS app, on a Mac with Xcode
```

check the parts you changed:

```sh
bun run check:boundaries                    # workspace imports
(cd core && bun run check && bun run test)  # shared TypeScript
(cd web && bun run check && bun run test)   # the site
(cd app && bun run check && bun run test)   # the iOS app
(cd backend && just check)                  # the API
```

the local site talks to the live API, so anything you do while signed in is real.

[CONTRIBUTING.md](CONTRIBUTING.md) covers pull requests. [issues](https://tangled.org/plyr.fm/plyr.fm/issues) are on Tangled.

## docs

[docs.plyr.fm](https://docs.plyr.fm) is for people using plyr.fm and building on it. [docs/internal](docs/internal/) is for working on it.

## license

[MIT](LICENSE)
