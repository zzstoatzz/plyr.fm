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

needs [just](https://just.systems) and [Bun](https://bun.sh).

```sh
just dev        # the site at http://127.0.0.1:5174
just check      # check and test the site
just ios        # the iOS app, needs Xcode and Node.js
just check-app  # check and test the iOS app
just check-api  # check and test the API, needs Zig and uv
```

the local site talks to the live API, so anything you do while signed in is real.

[CONTRIBUTING.md](CONTRIBUTING.md) covers pull requests. [issues](https://tangled.org/plyr.fm/plyr.fm/issues) are on Tangled.

## docs

[docs.plyr.fm](https://docs.plyr.fm) is for people using plyr.fm and building on it. [docs/internal](docs/internal/) is for working on it.

## license

[MIT](LICENSE)
