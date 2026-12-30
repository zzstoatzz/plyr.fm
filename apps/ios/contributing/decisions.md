# decisions

What is settled for the app, and what is known and open. A review
never re-raises a **settled** item as a finding; to change one, propose it to
nate first. Add an entry when a PR settles something.

## settled

- **The look is settled.** Palette, glass and card surfaces, button shapes,
  lowercase voice, toasts, resume and media controls match across the site and
  the app. Improve within that; don't redesign it.
- **Phone first.** A change is judged at phone width with a finger, rendered.
- **SvelteKit owns web and Expo owns iOS and Android.** Both use
  `@plyr/next-core` for shared logic. Platform adapters stay in their client.
- **The client writes records and the appview is read-only.** Credentials
  stay inside the OAuth adapters.
- **Playback lives above the route stack** in `PlaybackProvider`; screens
  issue commands through `usePlayback`.
- **On iOS 26 the tab bar is ours, its glass is Apple's** (nate, 2026-12-28).
  `GlassTabBar` draws bare icons over a hidden `NativeTabs`, which still owns
  the tabs and their pages. The selection is a `UISegmentedControl` with its
  track hidden, the only system control besides `UITabBar` whose glass can be
  dragged; never imitate the material or its motion. Sliding along the tabs
  opens each page as the glass reaches it, not on release (nate, 2026-12-29);
  native code does it, so a busy JavaScript thread can't hold up a slide,
  and a tab comes back on the page it was left on. JavaScript hears where the
  finger rests, not every tab it passes: the router draws much of the app again
  for each one. So a tab's page and header must be right before it hears.
  `TabFade` keeps the icons
  readable over any page. Shared detail routes stay in the tab that opened
  them. OAuth completion is outside the tab stacks.
- **Now Playing uses a native Modal.** It stays above the route stack and handles hardware Back.
- **Queue and settings live with the coordinator** behind one service-auth
  permission, not in a Space. The exception is hidden tags (the "show AI-made
  tracks" switch): they are the listener's own choice about what any app shows
  them, so they live in an `fm.plyr.preferences` record at key `self` in the
  listener's account (nate, 2026-12-02). No record means the defaults; an
  account without one is given the device's value on its first sync.
  `packages/core/src/feed-preferences.ts` is the only place that splits the two.
- **A gated track is on disk only while it plays, and only when AVPlayer
  refuses it as it downloads** (nate, 2026-12-25). `gated-audio.ts` writes that
  track to a temporary file, plays it, and deletes it when the player lets go;
  anything left by a crash goes at the next launch.
- **Shared controls first.** `Action`, `Field`, `Page`, `Copy` in
  `controls.tsx`, `Text`, `ActionRow`, `Sheet` and `useAppearance` before a
  new styled element.
- **Reusable native accessibility behavior lives in `src/behaviors/`.** Exercise it with platform accessibility controls.
- **Uploads run in the app-level queue** (`src/publishing/upload-queue.ts`),
  mounted above the route stack like playback. The upload page only queues a
  track and resets; background jobs on both clients show as one ring pill in the toast stack (core `job-pill.ts`: the cover ringed with an arc per job, paused, amber problems that wait to be cleared, one grown "up" moment, then gone). progress never toasts. on iOS the Lock Screen Live Activity mirrors it while the app is in the background.
  WAV, FLAC, AIFF, Ogg and WebM go through plyr storage with the server's MP3
  playback copy (the original stays downloadable); small MP3, AAC and AAC M4A
  files go straight to the account's PDS. Storage consent is asked
  once per account on a device.
- Discoverability goes through one-time hints, never through content peeking
  in from an edge. Add a hint to the registry in `src/hints.ts` (priority
  order; `after` chains them into a tour) and draw it with `<Coachmark>` beside
  its target. One shows at a time, and seen state is kept per account on each
  device. Mark it seen when the person does the thing it teaches.
- **Web navigation (nate, 2026-11-18, #2785).** Desktop: a sidebar with
  search as a field first, then home, library and upload, an "explore" group
  (radio, atlas, stats), and an account card at the bottom whose menu holds
  portal, settings, keyboard shortcuts and sign out. Settings and shortcuts
  are not nav items; `?` opens shortcuts. Phones: a floating glass tab bar
  (home, search, library, upload, you) like the iOS app, with the player
  floating above it. Nav icons are Phosphor (regular, fill when current) and
  the current item gets an accent tint.

- Selling (2026-11-19, nate picked mockup A): an artist's support link and
  per-release buy links live in account settings (`supportUrl`, `buyLinks`),
  not a lexicon, and the artist read publishes them as `support_url` and
  `offers`. Buy is an outlined pill beside play (its own row on phones, web and
  iOS); a track falls back to its album's link. A link never unlocks closed
  audio and always says so. `Offer.provider` (`'link'` today) is where a
  provider plyr can verify, such as Atmosphere Money, plugs in, together with
  the access decider. atprotofans is not supported.

- Atlas rendering (2026-11-23, nate picked constellations, #2910): each track
  is joined to its nearest few same-cluster neighbours by near-transparent
  lines (alpha ≤ 0.12) that fade out when neighbours are far apart on screen.
  Artist faces are opaque with no ring or border. Labels use the app font, sit
  above their neighbourhood instead of on its dots, and step around faces.
  Light mode draws solid dots instead of glowing stars. `/atlas` unfurls with
  a committed still (`static/previews/atlas.jpg`, from `bun run
  atlas:preview`) that shows real faces, so regenerate it after removing an
  artist.
- The atlas on iOS (2026-11-23) draws the same map from `@plyr/next-core/atlas`
  (palette, neighbourhoods, fitting, loading), so a look change lands in core
  for both clients. During a pinch or drag the drawn map moves as one native
  transform and is drawn again at rest; a tap picks a track into a card that
  plays it or opens its page.

- Record ids name the record without a lookup. A plyr.fm track, album or
  playlist from a did:plc account is `trk_<plc id>.<rkey>` (`alb_`/`pls_` for
  `fm.plyr.list`); anything else is the prefix + base64url of its AT-URI. The
  appview issues only that form. Older long ids still resolve: pages redirect,
  XRPC `uri=` and the queue protocol accept them, and stored client state is
  rewritten to the short id when it is read. The codec lives in three copies
  (backend `record_id.zig`, core `record-ids.ts`, `apps/web/edge/link-preview.js`)
  that must issue the same id.
- Siri ("play X on plyr.fm") is SiriKit's `INPlayMediaIntent`, handled in the
  app with no extension (`modules/siri`). The search Siri resolves against runs
  natively against `fm.plyr.unspecced.search`, minus the blocks JS mirrors in,
  so Siri gets an answer before JS is up; JS plays the pick the way that page's
  play button does. iOS 27's App Intents `.audio.playAudio` schema replaces it
  once builds use Xcode 27.

- Sleep timer (2026-12-14): off by default and never remembered across
  launches, and it takes no room in now playing until it runs (nate,
  2026-12-14, after Spotify's music player): now playing's ⋯ (top right, the
  corner the condensed pause takes over on scroll) opens the track menu with
  "sleep timer" first, offering a slider from 5 minutes to 6 hours (2026-12-29;
  a slow drag counts single minutes, `packages/core/src/sleep-slider.ts`) or the end of this
  track; only a running timer shows, as a moon chip with the minutes left
  beside the ⋯. A live broadcast's ⋯ is just the timer. The timer pauses once and turns itself off, but only after
  playback has actually stopped. The model is `packages/core/src/sleep-timer.ts`; one
  `SleepTimerHost` under `RadioPlayback` checks it on every playback tick
  (they keep arriving on a locked phone), so queue and radio both pause. For
  "end of this track" the queue pauses itself on the finish (`pauseAtEnd`)
  instead of moving on and goes back to the start (a finished player won't
  play from its end), so play afterwards starts that track over; a track the listener skips to becomes the one to
  end on; radio is paused just before the song ends. Hidden in a jam and while
  the queue plays on another device, since neither is this phone's to pause.

- **Stats lead with people, not plays (nate, 2026-12-14, after "way
  overindexed on plays").** `/stats` and one artist's stats open on likes
  (one per person per track) and playlist adds for the range, stacked per
  day (per week for year and all time) with the cover of each busy bar's most
  acted-on track perched on it; plays are one quiet line and a faint line
  behind the bars. Picking a bar lists who did what. Playlist add times are
  plyr's own observation (`plyr_index.list_member_adds`, stamped by triggers
  in the ingester's projection, migration 0077): a list record has no time
  per item. Like play counts, a replay cannot bring them back; it dates every
  member by its list's createdAt.

- **A quiet device steers the one that plays (nate, 2026-12-16, "do what
  spotify does").** When another open plyr.fm on the account holds the sound,
  this device shows that device's play state and a running clock, names it
  ("playing on iPhone") in a bar under the web dock and in iOS now playing,
  and play, pause, next and track picks act on that device
  (`moveOutput: false`). Only "listen here" (the bar), a "play on" pick, or
  playing something new brings the sound over. Devices name themselves at join
  (`packages/core/src/device-label.ts`); the list rows come from `packages/core/src/play-on.ts`
  on both clients.
- **Sign-in asks for permission sets, not a list of parts** (nate, 2026-12-17).
  One `fm.plyr.authFull` (aud = the jams service) for everyone and
  `fm.plyr.authModerate` (aud = the appview) from the queue page, following
  grain rather than splitting by app area. `blob`, `createReport` and teal
  stay separate parts. The sets are built in `packages/core/src/permission-sets.ts`;
  `bun run lexicons` writes `lexicons/permission-sets`, which publish on merge.
- **plyr's services are named `did:web:api.plyr.fm` in sign-in grants** (nate, 2026-12-17).
  The appview is `#plyr_appview` and the jams coordinator `#plyr_jams`, so a
  consent screen never shows a next.plyr.fm name. The old names
  (`did:web:api.next.plyr.fm`, `did:web:jams.next.plyr.fm`) stay accepted and
  registered for sessions granted under them; `signsUnderHeldNames` mints
  service tokens under whichever name a session holds. The managed-space app
  (`did:web:api.next.plyr.fm#plyr_space`) and the `fm.plyr.next.*` space
  types stay, because artists' records name them.
- **plyr.fm links open in the app** (nate, 2026-12-29). iOS sends the app only
  the pages listed in `apps/web/edge/app-links.js`; sign-in, settings and
  anything the app has no screen for stay in the browser. Phones reread that
  list about once a week, so add a page there once the app that has it is out.

## known and open

- The account picker's combobox (the only one, and it passes the APG combobox
  check) is still hand-rolled and listed in `scripts/lint-exemptions.json`.
  Tabs, open overlays and the queue's reorder handle live in `src/behaviors/`.
- The reorder handle is `adjustable` (a slider on web) with the queue position
  as its value, so ArrowUp lowers the value, the reverse of an APG slider. It
  is checked by `check-queue-drag`, not `checkPattern`'s slider rules.
- The permission for queue and settings is still named for joining a Jam.
- Sensitive artwork is not filtered from Media Session.
- Native has no next/previous on the lock screen beyond the iOS patch.

- Holding a track (2026-12-30): the finger that opens the menu can slide to an
  action and let go to do it (`src/menu-slide.ts`); let go anywhere else and
  the menu stays for a tap. The first action is always the one nearest the
  finger, so a menu above the row reads from the bottom up, Apple's `priority`
  menu order. In the queue a hold still carries the row and a swipe removes it.
