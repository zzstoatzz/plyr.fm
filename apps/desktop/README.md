# desktop

plyr.fm in a window of its own, made with [Tauri](https://v2.tauri.app). The app opens https://plyr.fm itself: a web
release reaches it on the next load, and no server has to know about it. Rebuild it only when something in this folder
changes.

- the one page it carries, `start/index.html`, opens the site once it answers, and says so while there is no connection
- links that leave the site open in your browser. so does sign-in, which comes back through `fm.plyr:/oauth/callback`
  (`apps/web/src/lib/desktop-app.ts`)
- the site can't call into the app: it has no Tauri commands and no capabilities
- a newer version of the app itself is fetched from https://plyr.fm/desktop/latest.json and put in place when the app
  quits. it has to be signed with our update key; losing that key means everyone downloads the app again by hand

The site's colors need Safari 17.5 (`light-dark()`), and the app draws with the Mac's own copy of it, so the oldest macOS
it opens on is 14.5 (`minimumSystemVersion`). Raise it when the site starts to need something newer.

Build it on a mac with our Developer ID and the update key (`TAURI_SIGNING_PRIVATE_KEY` and its `_PASSWORD`):

```sh
cd apps/desktop
cargo test
bunx @tauri-apps/cli@2 build # target/release/bundle/macos/: plyr.fm.app, and .app.tar.gz + .sig for updates
```

For a build other people download, add `--target universal-apple-darwin` and an App Store Connect key
(`APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_PATH`), so Apple notarizes it. The disk image is made with `hdiutil`
from the finished app, then signed, notarized and stapled too: Tauri's own step for that drives Finder on screen.

On Linux it is an AppImage, built on Ubuntu 22.04 so it starts on anything as new as that. The GStreamer plugins
installed there (`base`, `good`, `bad`, `libav`, `pulseaudio`, `alsa`) are what it can play:

```sh
bunx @tauri-apps/cli@2 build --bundles appimage # target/release/bundle/appimage/: .AppImage, and its .sig for updates
```

It goes online as `plyr.fm.AppImage` beside the Mac files, in `images.plyr.fm/desktop/{version}/`.
