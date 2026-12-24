<h1><a href="https://plyr.fm"><img src="docs/readme/logo.svg" width="32" height="32" align="center" alt="" /></a> <a href="https://plyr.fm">plyr.fm</a></h1>

an audio app on [AT Protocol](https://atproto.com). play tracks, albums and playlists, put up your own, tune in to radio, or listen with friends in a jam.

[**listen**](https://plyr.fm) · [get the iPhone app](https://testflight.apple.com/join/bkfHsqJn) · [docs](https://docs.plyr.fm) · [issues](https://tangled.org/plyr.fm/plyr.fm/issues)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: light)" srcset="docs/readme/phone-light.webp" />
  <source media="(max-width: 600px)" srcset="docs/readme/phone-dark.webp" />
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/desktop-light.webp" />
  <img src="docs/readme/desktop-dark.webp" alt="plyr.fm: the atlas, a map of tracks by sound, and a track playing on a phone" />
</picture>

## use

listening needs no account, and neither does reading the API. this week's most liked tracks:

```sh
curl "https://api.plyr.fm/xrpc/fm.plyr.unspecced.getTopTracks?period=week&limit=5"
```

the [developer docs](https://docs.plyr.fm/developers/) cover the rest, including a [Python SDK and CLI](https://docs.plyr.fm/developers/python/). agents can read [llms.txt](https://plyr.fm/llms.txt).

## develop

needs [just](https://just.systems) and [Bun](https://bun.sh).

```sh
just dev        # run the site
just check      # check the site
just ios        # run the iOS app
just check-app  # check the iOS app
just check-api  # check the API
```

the iOS app also needs Xcode and Node.js. the API needs Zig and [prek](https://github.com/j178/prek).

the local site uses the live API, so what you do signed in is real. [CONTRIBUTING.md](CONTRIBUTING.md) has the rest.

## license

[MIT](LICENSE)
