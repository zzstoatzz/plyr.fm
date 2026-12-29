# desktop

plyr.fm in a window of its own, made with [Tauri](https://v2.tauri.app). The app opens https://plyr.fm itself: a web
release reaches it on the next load, and no server has to know about it. Rebuild it only when something in this folder
changes.

- the one page it carries, `start/index.html`, opens the site once it answers, and says so while there is no connection
- links that leave the site open in your browser. so does sign-in, which comes back through `fm.plyr:/oauth/callback`
  (`apps/web/src/lib/desktop-app.ts`)
- the site can't call into the app: it has no Tauri commands and no capabilities

Build it on a mac with our Developer ID, then replace `~/Applications/plyr.fm.app`:

```sh
cd apps/desktop
cargo test
bunx @tauri-apps/cli@2 build # target/release/bundle/macos/plyr.fm.app
```
