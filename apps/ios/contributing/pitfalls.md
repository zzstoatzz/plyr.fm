# pitfalls

Things that cost real time on the app and the site. One line each, with what to do
instead. Add one when something bites.

## judging a change

- **An open tab keeps the build it loaded.** Reload after a deploy before
  deciding whether a fix worked.
- **A green check can measure the wrong thing.** A URL change instead of what
  was drawn, a fixed wait instead of the event, an element's absence when it
  had only become hidden. Assert what the user sees.
- **UI shipped before anyone looked at it on a phone** has come back as
  wrapped tag rows, a queue under Now Playing and a duplicated pinned header.
  Render at 390px with a finger in mind, look, then ship; show a mockup when
  the direction is a choice.
- **An Expo bundle export doesn't verify native.** It proves the bundle
  compiles. Check lifecycle, gestures and audio on a simulator or device.
- **Merging without CI** during an Actions outage meant deploying by hand.
  Wait for CI; a manual deploy needs the owner's say-so.

## platform

- **`<Link asChild>` drops a style function on its child** and throws on a style
  array in dev. A tile shipped as dark-on-dark this way (#2866). Give the child
  one `StyleSheet.flatten`ed object and keep pressed state with
  `onPressIn`/`onPressOut`.
- **An app-level bottom inset stops content above Liquid Glass.** On iOS 26
  put the tabs and player accessory in the native tab controller and let it
  own the insets. The fallback tab bar still owns its own bottom inset.
- **A full-size avatar can displace the iOS tab bar.** Give the native
  image source explicit point dimensions so UIKit gets a tab-sized icon.
- **A hidden native tab cannot receive a deep link.** Keep /upload reachable
  from the other stacks so incoming audio still opens the sign-in flow.

- **Browser globals can crash native startup.** Keep browser integrations in `apps/web`.
- **The iOS player depends on a pinned `expo-audio` patch.** Changing it needs
  a native rebuild; see [patches/README.md](../../../packages/patches/README.md).
- **expo-audio releases the iOS audio session when a track ends.** On a locked
  phone the queue then never starts the next track (#3182). Create players with
  `useOutputPlayer()`, which keeps the session; the `audio-session` lint rule
  enforces it. The expo-audio patch also holds a background task between tracks,
  and the next track's lookup is warmed again as the current one ends.

## web layers and space

- **A Svelte effect teardown reads the state it ran with.** Checking `player.liveStation` in a teardown sees the old station, so the radio embed stopped the station just picked. Act on a switch in the handler that makes it.
- **A hidden action menu can duplicate a track link.** When restoring focus after navigation, match visible controls, not hidden menu links with the same href.
- **A popover inside Now Playing can inherit its dismissal gesture.** Mark the popup body `data-player-no-pull` and swipe its text in the browser check.
- **An absent shelf can still reserve a CSS grid row.** Add its area only while the shelf renders; the desktop links menu belongs beside the brand, without a separate Home header row.

## network and data

- **Signed-in API calls work only from the configured origins and
  `http://127.0.0.1:5174`.** Use that port locally, and a proxy for a phone on
  the LAN, instead of widening CORS.
- **The API returns full-size artwork only.** Thumbnails are at
  `images.plyr.fm/images/<id>_thumb.webp`.
- **A missing PDS capability is not "this account syncs on-device".** No basic
  feature may depend on a capability only some PDSes offer.
- **Other apps write to the same records.** Keep published lexicon shapes and
  preserve fields this app doesn't know.
- **A new scope part breaks fresh sign-ins on zds for up to 10 minutes.** zds
  caches client metadata and refuses any part it doesn't list. Register a part
  (or a permission set's include) one deploy before sign-in asks for it.

## checks

- **A panel or sheet that keeps its fetched data in component state refetches
  on every open**, and its content pops in each time (the queue's suggestion
  strips did this). Keep what it shows in a session store or a
  `@plyr/next-core/keyed-cache` that outlives the mount, keyed by what the data
  depends on (track, artist, account), and draw the cached value on the first
  frame. See `queue-suggestion-store.ts` and `track-extras.ts`.

- **Refetching a list on focus with `reload()` drops the pages someone already
  loaded.** Use `revalidate()` from `usePages`, which refetches the loaded
  pages and swaps them in.
- **A queue started from a list keeps your picks above the collection.** A
  pick can't be moved below the "from …" line, so a drag or key that would
  cross it does nothing. Exercise long drags with collection tracks.
- **The account list reads the OAuth library's own session store.**
  `storedSessionDids()` in `src/storage.ts` lists the MMKV store
  `expo-atproto-oauth-client.session`, whose keys are dids. Recheck the id and
  key layout when bumping `@atproto/oauth-client-expo`.
- **A part added to a permission set goes in the set's `added` list.**
  `upgradeScope` asks for `include:fm.plyr.authFull` only when a session holds
  every part of the set, and sessions granted the set before it grew lack the
  new part. List each later part in `added` (core `auth-config.ts`, FULL_SET),
  or those sessions fall back to asking part by part and never pick up the
  growth. A fresh sign-in right after the deploy that grows the set can still
  get the old set for a few minutes, until the lexicon publish lands.
