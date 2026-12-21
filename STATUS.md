# plyr.fm - status

plyr.fm runs on **next** (`next/backend` zig appview, `next/web` SvelteKit,
`next/app` Expo iOS, `next/core` shared TypeScript) since the flip on
**December 13** (#3087). A merge to main ships to production; there is no
staging ([environments](docs/internal/deployment/environments.md), #3370). The
legacy stack's apps, databases and workflows were deleted on December 20
(#3369); its code is still in `backend/`, `frontend/` and `services/`. Start with [next/README.md](next/README.md) and
`next/AGENTS.md`; the [cutover handoff](docs/research/2026-11-24-next-cutover/README.md)
is now history plus a short remaining list.

## long-term vision

### the problem

today's music streaming is fundamentally broken:
- spotify and apple music trap your data in proprietary silos
- artists pay distribution fees and streaming cuts to multiple gatekeepers
- listeners can't own their music collections - they rent them
- switching platforms means losing everything: playlists, play history, social connections

### the atproto solution

plyr.fm is built on the AT Protocol (the protocol powering Bluesky) and enables:
- **portable identity**: your music collection, playlists, and listening history belong to you, stored in your personal data server (PDS)
- **decentralized distribution**: artists publish directly to the network without platform gatekeepers
- **interoperable data**: any client can read your music records - you're not locked into plyr.fm
- **authentic social**: artist profiles are real ATProto identities with verifiable handles (@artist.bsky.social)

### the dream state

plyr.fm should become:

1. **for artists**: the easiest way to publish music to the decentralized web
   - upload once, available everywhere in the ATProto network
   - direct connection to listeners without platform intermediaries
   - real ownership of audience relationships

2. **for listeners**: a streaming platform where you actually own your data
   - your collection lives in your PDS, playable by any ATProto music client
   - switch between plyr.fm and other clients freely - your data travels with you
   - share tracks as native ATProto posts to Bluesky

3. **for developers**: a reference implementation showing how to build on ATProto
   - open source end-to-end example of ATProto integration
   - demonstrates OAuth, record creation, federation patterns
   - proves decentralized music streaming is viable

---

**started**: October 28, 2025 (first commit: `454e9bc` - relay MVP with ATProto authentication)

---


## recent work

### December 2026

Everything below is live on plyr.fm: a merge to main ships to production, and
there is no staging (#3370). Before December 13 the same merges landed on
next.plyr.fm.

#### the flip: plyr.fm is next, and legacy is deleted (#3081–#3220, #3369, #3370, December 1–20)

On December 13 at 07:11Z one PR (#3087) plus the DNS and Pages steps made
plyr.fm, www.plyr.fm and api.plyr.fm the next stack. No announcement post went
out from the plyr.fm account in the window. The twelve days before were
readiness: a dress rehearsal (#3104, December 2); downloads-off and private
legacy audio copied into next (#3100–#3103); live checks run as dedicated
pds.plyr.fm accounts kept out of discovery (#3109, #3187) with a nightly
rehearsal (#3090) that had to go green twice; reports for comments and artists
(#3106); `/terms` says what plyr.fm asks of AI-generated audio (#3086) and
`/privacy` says what plyr.fm's own PDS is for (#3196). Old gated tracks became
owner-only instead of a 401 for everyone (#3118) and now come over into spaces
through the artist's own session (#3161, #3164, #3166), which closes the open
"what to tell those artists" decision.

After the flip, a replay of two weeks of real links found the gaps: artists who
never saved a plyr profile got a page (#3211), listeners with only likes or
playlists got one too (#3279), over-long legacy bios, album names and
descriptions are read shortened (#3215–#3217, projection version 9), old
api.plyr.fm paths that still get traffic redirect (#3220) with a migration
guide (#3219), shared links, scrobbles and oembed point at plyr.fm (#3208), and
likes on a profile went back to off by default (#3283): next had dropped that
setting, so every account's likes were public on its page from December 13 to
16. The `plyrfm` SDK, CLI and MCP moved into `next/python` and speak next's api
(#3214, #3247, #3282); the Subsonic API is back at `/rest`, signed out (#3246,
#3248); audio and covers load from media.plyr.fm, because Cloudflare's browser
check on `workers.dev` refused stock Python clients (#3249); docs.plyr.fm is the
new docs site, hosted on wisp.place (#3130, #3136, #3213, #3272).

Sign-in stopped saying next.plyr.fm: the iOS app signs in as plyr.fm over the
air (#3273), plyr's services answer as `did:web:api.plyr.fm` (#3300, #3301,
#3304), and the consent screen shows one plyr.fm line from two published
permission sets, `fm.plyr.authFull` and `fm.plyr.authModerate`, instead of about
twenty grants (#3298, #3299; the mechanism underreacted's granular-permissions
post describes). Signed-in accounts accept the current terms once, recorded per
version (#3296, #3302). Legacy was deleted on December 20: Fly apps, the
`plyr-prd` and `plyr-moderation` databases, two staging buckets, and the 17
workflows that deployed or read it (#3369), with a restore-verified dump kept
in R2. COSTS.md puts the month at about $96 before the stop and about $61 after.

#### uploads: Kye Fox's stuck FLAC album, and the three weeks it started (#3224–#3239, #3315–#3322, #3334, #3353–#3368, December 14–20)

kyefox.com uploaded an album of FLACs from Bandcamp on December 13 and it sat in
"converting"; trying again with MP3s left them unable to start a new album
(#3226). The cause was a clock: the converter read TLS trust once at startup,
its machine had been up since December 2, and the audio worker's certificate
renewed December 11, so every FLAC, WAV, AIFF and Ogg upload failed for three
days (#3224). The fixes after that were about a slow upload never being a trap:
stop any upload or album from anywhere, and keep uploading while earlier tracks
convert (#3225); tracks take turns writing records, after the first pipelined
album failed 7 of 10 (#3227); background jobs pause through outages and speak
in plain words (#3229, with a [retrospective](docs/internal/retrospectives/2026-12-14-stuck-flac-album.md));
replacing audio is a background job (#3237); one ring pill for every job
(#3239), which names its step instead of a made-up percent (#3353). A second
round came from gnikxela0328's "first upload failed completely" (#3306) and a
red album check ([retrospective](docs/internal/retrospectives/2026-12-18-album-check-red.md)):
finished uploads hold bytes, not upload slots (#3318), album uploads always
make their album and cover (#3334), a finished album no longer blocks the next
(#3364), dropped connections retry and failed album tracks get "try again"
(#3365, from nate's own six-track voice memo album), hung PDS reads and cover
writes are re-asked after 15 seconds (#3366, #3368). Several voice memos can be
shared from iOS into a new or existing album (#3354), the album cover goes on
each track's record (#3260, #3261, after Kye's cover report, with #3256 and
#3258 following a PDS `getBlob` redirect), and "explicit" is an E badge that
hides nothing, separate from the sexual-content switch (#3327; al9000.com's
podcast was missing from its own tag).

#### stores: from a two-account pilot to every artist (#3119–#3129, #3200–#3203, #3328–#3352, #3371–#3376, December 4–21)

An artist connects a store in get paid and picks products under "people you
choose" (#3119, #3121); a listener who can't play a track sees "buy it on
bazaar, then it plays here" with a button to the product page (#3129, #3311,
#3323). Receipt rules name a format, an issuer and a good (#3202, #3203), and a
single opens for buyers of the single or the album (#3200, #3201). plyr keeps
its own proven copy of policies and receipts, so a gated play no longer waits
on anyone's PDS (#3328), and plays audio from a space a store runs as long as
the artist wrote it there (#3331; the managing-app arrangement in Nick
Gerakines's space-access post). Bought tracks start like public ones, including
on iOS and for WAV and AIFF originals (#3339–#3345, #3362). Now playing shows
who bought a track (#3347, #3348) and buyers see "you bought this" wherever a
buy link would be (#3351, #3352). On December 21 any bazaar seller's own
storefront counts, the address is checked when connected, and store receipts
opened to every artist (#3373, #3375, #3376), with an artist guide (#3371);
this is the third-party role bazaar's integration handbook describes. bazaar is
the only provider. An [artist setup skill](next/artist-agent/skill/SKILL.md)
lets an artist's own agent do the setup (#3179, #3191–#3193).

#### private things: plyr reads as itself, only-you playlists (#3071, #3176, #3284–#3286, #3310, #3338, December 1–19)

The space syncer reads as plyr by client attestation since the day of the
permissioned spaces developer beta (#3071, December 1; poe's atmosphere dispatch
of that day covers the beta). Sign-in always asks for space permissions (#3176),
and an old sign-in without them is told to sign in again (#3310). A playlist
can be only-you: one space per playlist, read and written by the owner's app
straight to their PDS, never synced by plyr (#3284). Only-you tracks can change
cover and title (#3338) and list without waiting on covers (#3286).

#### the player: several devices, Siri, a locked phone (#3180–#3188, #3230–#3238, #3287–#3295, #3336, December 9–19)

A quiet tab or app says "playing on iPhone · listen here", steers the device
making sound, and a "play on" list moves it (#3287–#3291). iOS got Siri
(#3180, #3181; the spoken name was dropped because Siri heard the podcast app
Player FM, #3188), next-track on a locked phone (#3182), an opt-in sleep timer
(#3230, #3233), and a fix for the app going deaf to taps while a song played
(#3336). Web got the ⋯ menu in now playing (#3264) and finger scrubbing on the
mini player (#3238, #3242). Keep playing is on by default (#3172), tab pages
keep what they read (#3293), and long names slide on one line (#3262).

#### moderation: written rules, an MCP for moderators, Claude for what no rule fits (#3082, #3153–#3171, #3257–#3259, #3265, #3309, December 1–18)

herald DMs moderators about new reports and flags (#3082, #3153, #3154). Rules
are written in `rules.toml` as when / do / note / mode, give each waiting
review one undoable verdict, and never label (#3163–#3169); moderators' agents
work the queue through an MCP server with per-agent keys. A person's allow now
clears the same match for the rest of that uploader's account, and Claude reads
what no rule fits, closing only a sure "nothing wrong" on a check's flag
(#3257); this is the decisions-feed-detection loop ROOST's Coop write-up names
as its direction. Report, block and delete account are on iOS (#3146) and web
(#3265, #3266); blocks live on the listener's own preferences record, as does
the "show AI-made tracks" switch (#3117), and the atlas leaves out artists
whose `community.lexicon.preference.ai` record denies embedding (#3116, the
record from Nick Gerakines's April post). Charts weigh likes per person per
day, after one account liked 1,130 tracks in an afternoon (#3309).

#### both clients: parity as a check, the you page, shared motion (#3132, #3150, #3263–#3278, #3357–#3360, #3372–#3379, December 5–21)

CI fails when something exists on one client only (#3270), after a sweep that
evened out track pages, search, artist links, the album link and account menus
(#3263–#3276). Comments are one design (#3150); albums and playlists edit in
one sheet (#3372, #3374); the you page is a wall of covers grouped by month
(#3377–#3379); stats lead with who liked and who added to playlists
(#3252–#3254). Web and iOS share springs from `core/motion` (#3357–#3360).
Images are right-sized and edge-cached (#3132, #3133, #3243).

#### smaller

mu.social's stuck embeds were public tracks with downloads off (#3099, fixed
and replied December 2); the radio embed got its dial back (#3321); pds.plyr.fm
is on zds 0.28.1 (#3178, #3245); the database writer is its own role, not the
owner (#3156); the status podcast publishes straight to plyr.fm's PDS (#3084);
teal.fm survives signing in again and radio scrobbles on iOS (#3189, #3204).

### November 2026

See `.status_history/2026-11.md` for detailed history. Headlines: next went
from a read-only zig appview to the client people use, with the web client
moved back to Svelte on November 14 (#2280–#3001); the `at:space/` wire form,
who can listen in edit track, and plyr's own PDS at pds.plyr.fm (#3012–#3062);
next's own labeler at moderation.plyr.fm and herald (#2794–#3050); buy links,
then the first bazaar receipt rule (#2795, #3051, #3052); opt-in remembered
sign-in (#3058, #3059); legacy's last releases.

### October 2026

See `.status_history/2026-10.md` for detailed history. Headlines: renderg.host's
plylst and the API changes it asked for (#2250–#2254, prod `2026.1031.194332`);
protected audio stays on the artist's PDS through a playback Space, and
owner-only listening hides metadata too (#2233–#2249); tags are part of the
track record and the labeler can label an account `ai` (#2201, #2208); latest
shows at most three tracks per artist per week (#2209); the upload page asks
heavy uploaders for sponsorship and an explicit pause list (#2184, #2197);
listening history with a `track_plays` series (#2191–#2220); the sign-in page
says where you're going (#2186–#2195); the first anniversary (October 28).

### September 2026

See `.status_history/2026-09.md` for detailed history. Headlines: the radio
page became the sister-radio fork and four catalog stations joined Ana's
sister network (#2097–#2107, September 28 — prod `2026.0928.035150`,
`2026.0928.140223`, `plyr-radio` Fly app; open: #2102, physical-iPhone
checks); Top Tracks opens on the past month (#2108, announced September 28);
the musician studio was paused, then removed (#2083, #2094); the upload
pipeline got `/health/freshness` and the reaper swept its null trap (#2084,
#2085, #2087); Blacksky's `repo:?` sign-in fix (#2089); the status podcast
moved to Gemini 3.8 in a step the writer cannot see (#2090, #2092); an upload
is two writes and one promise (#2075); the DPoP nonce was thrown away after
every request (#2072, #2073); publishing permissions are independent of
storage (#2047–#2058); the track-identity collision (#2026–#2028); the
spotify footer (#1987–#2004).

### August 2026

See `.status_history/2026-08.md` for detailed history. Headlines: client-side
writes phase 0 shipped August 31, reverted September 1 (#1948–#1952); resumable
uploads (#1947); attested.network supporter gating (#1936–#1939); access is the
space credential (#1930); the queue as a surface (#1907–#1924); editing a track
deleted its PDS audio (#1904).

### November 2025 – July 2026

See `.status_history/`, one file per month, `2025-11.md` through `2026-07.md`.
Arcs that used to sit under current focus are in `2026-09.md` with their open
threads; anything still live is in known issues.


## priorities

### current focus

**after the flip**: plyr.fm has run on `next/` since December 13 and legacy is
gone. Left from the cutover plan
([plan.md](docs/research/2026-11-24-next-cutover/plan.md) section 0): the App
Store 1.0 submission, which Apple held on December 6 asking for a recording and
written answers (state not rechecked since December 10; the app reaches phones
through TestFlight and over-the-air updates); the tangled move
([tangled-move.md](docs/research/2026-11-24-next-cutover/tangled-move.md), not
started, and `just release` no longer mirrors there); "remove my data" for what
plyr itself holds; and the Neon project, still named `plyr-stg`.

**uploads**: #3306 (album upload UX) and #3226 are open. The pieces are in
(stop anywhere, retries, named steps, albums as one group in the upload list
#3367), and the two retrospectives list what the tests now catch (#3319, #3322).

**selling and support**: store receipts are open to every artist with bazaar as
the only provider (#3376); providers are still switched on one by one.
Atmosphere Money paywalls, announced as an open item on November 25, are not
built. The voice-note sheet waits on its mockup (#3053).

**private media on permissioned spaces**: the December 1 developer beta is the
contract. Next protocol move: #2574. Only-you playlists cover new playlists
only; moving one in or out, covers, reordering and invites are their own
chunks (#3284). "People you pick" per track still needs a per-track
memberspace.

**moderation**: the `full_copy` rule was still in dry run on December 15
(#3257); AI upload scan budgets (#3000) and the AI policy draft (#3009) are
open; DMCA notice and counter-notice pages (#1715).

### known issues

- **everyone signed in once more at the flip** (December 13). api.next.plyr.fm and jams.next.plyr.fm keep serving because they are DIDs baked into records; next.plyr.fm pages 301 to plyr.fm.
- **some accounts' hosts cannot play private or bought tracks**: a host that answers `getDelegationToken` with 501 gets "your hosting provider doesn't support private tracks yet" (#3024). Which hosts still do that after the December 1 beta has not been rechecked.
- **a buyer can be missing from "who bought this"** while their play still works: the list reads plyr's proven copy of receipts, playback can still read their repo live (#3347).
- **a store saved without a storefront address** (the pilot's) reads as whereditgo.diamonds' storefront (#3373).
- **the Subsonic API is signed out** (#3246): any username is accepted, nothing gated is served, scrobbles are acknowledged and not counted.
- **Siri reaches plyr.fm only by its alternative names** (#3188); a spoken name collides with the podcast app Player FM.
- **remember me helps only where the host remembers approvals** (#3059); the signing key must never be replaced.
- **uploads straight to someone's own PDS can't be refused for unaccepted terms** (#3296); the prompt covers them.
- **an owner-only work's public PDS record from the legacy era still names it** (#2245). New only-you uploads put the whole record in the private space.
- **66 tracks lost their PDS blob to the August edit bug** (#1904); the signed-in "move audio onto your PDS" prompt (#2924) is the repair path.
- **the iOS lock-screen scrubber cannot be dragged in the web app** (#1870); the native app has its own controls.
- **baseline**: six authored-record tests fail under ReleaseFast (#2452); Chromium cannot play ALAC-in-m4a radio tracks (#2427); anyio 4.12.1 carries CVE-2026-63374 (#3333); modules read other modules' tables in the backend (#3131).
- the November list (bazaar runbook vs records, the catalog diff count, legacy's open PRs and long legacy list) is in `.status_history/2026-11.md`; the legacy items went away with legacy.

### backlog
- drawn iconography: let people draw plyr's own icons doodl-style — slottable icon components, published icon collections, an explore page for them (nate, September 1: "soon, not exactly now"; the sibling repo `doodl` is the reference: `tech.waow.doodl.iconset` maps UI slots to drawing strongRefs)
- Jetstream audit trail / activity feed integration — persistent log of firehose events, toggle for visibility
- radio: a listener-side skip, and stations composed on the fly instead of prebaked lineups (#2077, from a `!skip` in stream chat, September 19)
- landing: headline totals from `/stats` and a "playing right now" strip of covers with relative timestamps, bandcamp-style (#2078)
- share to bluesky (#334)
- lyrics and annotations (#373)
- infrastructure consolidation — audit and migrate from Fly.io sprawl to Helm/K8s pattern (#907, reference: `../relay`)
- time-release gating (#642)
- UX for text-forward audio — declare a track as a reading/audiobook/podcast, link the source text, transcript as accessibility (user request, August 27; tags + description cover it functionally today)
- community-contributed audio for text posts — writer opts in, a reader records, writer approves; plyr's part is only a track record referencing an external text record, the approval/surfacing UX belongs to text-side clients (August 27)
- social activity feed (#971)


## technical state

### architecture

**next** (see `next/AGENTS.md`)
- `next/backend`: zig appview on Fly (sjc, near Neon), Postgres (a Neon project still named `plyr-stg`), Redis for queues and Jams, verified PDS projections from jetstreams, XRPC read methods under `fm.plyr.unspecced.*`, labels, policies, a proven copy of receipts, the Subsonic API at `/rest`, Logfire traces
- `next/web`: SvelteKit static build on Cloudflare Pages (plyr.fm), deploys on merge to main; an edge worker for link previews, oembed and old-link redirects; browser-owned OAuth, DPoP and PDS writes; optional confidential-client assertions from the api
- `next/app`: Expo / React Native for iOS, native OAuth, expo-audio, Siri, Voice Memos share extension, background uploads, OTA JS updates from CI, TestFlight builds from nate's mac; `next/tauri` is the desktop shell
- `next/core`: plain TypeScript shared by both clients (api client, PDS writes, queue and sync, personal playback across devices, Jams, play accounting, upload queue, access and ownership rules, motion); no UI framework, no platform code; a CI parity check keeps the two clients' features level
- `next/services`: jams coordinator, the space-stream consumer, processing (conversion), osprey (copyright and image rules), moderation (written rules, triage, the moderators' MCP), herald (moderation.plyr.fm posts and DMs); audio and image workers on Cloudflare with R2, served at media.plyr.fm
- `next/python`: the `plyrfm` SDK, CLI and MCP; `next/docs`: docs.plyr.fm on wisp.place; `next/artist-agent`: the artist setup skill and helper
- `infrastructure/pds`: plyr's own zds PDS at pds.plyr.fm (Fly, R2 backups), home of the plyr.fm account and the live-check accounts

**legacy** (Python / FastAPI backend, SvelteKit frontend, transcoder, `just release`): stopped December 13, deleted December 20; a restore-verified dump is in R2 and `audio-prod` / `images-prod` stay because old tracks still play from them.

**what's working on plyr.fm**: browser- or app-owned OAuth with multi-account, one-line consent and opt-in remembered sign-in; upload (resumable, large, lossless original on the PDS, background on iOS, albums from Voice Memos, stop and retry), replace audio, who can listen, albums, playlists (public or only-you) and covers on the PDS; player and queue across devices, Jams, radio, embeds, Siri and sleep timer on iOS, timed comments, likes, stats, atlas, search, tags, suggestions; stores with bazaar receipts, support and buy links; moderation (own labeler, reports, block, written rules, osprey, herald); the Subsonic API, SDK, CLI and MCP.

**deployment URLs**
- https://plyr.fm, https://api.plyr.fm, https://media.plyr.fm, https://pds.plyr.fm, https://docs.plyr.fm
- https://api.next.plyr.fm and https://jams.next.plyr.fm keep serving as DIDs; next.plyr.fm pages 301 to plyr.fm

### technical decisions

**why a zig appview and client-side writes?** the November 4
[inventory](docs/research/2026-11-04-rewrite-progress-and-scope.md) and the
[cost checkpoint](COSTS.md#next-backend-checkpoint-november-4-2026): the client
writes records to the PDS itself, the appview only projects verified repos, and
the running cost is a fraction of legacy's.

**why Svelte for web and Expo for native, with one core?** #2650 (November 14):
of native apps, a great web app and one codebase you get two; nate picked the
first two. Capacitor was rejected because web-view audio on iOS is where the
lock-screen scrubber is already stuck; Swift because Jams and private music run
on the Spaces SDK, which only exists in JS.

**why XRPC only for reads?** #2802/#2809: `fm.plyr.unspecced.*` query methods
any client can call, described by `/llms.txt`.

## cost structure

[COSTS.md](COSTS.md) as of December 20, after the legacy teardown: about
**$61/month** (Fly $31.26, Neon $19.70, AuDD $5, Modal $3.11, Cloudflare $2.06),
about $66 with pds.plyr.fm, against about $96 for legacy alone before the
December 13 stop. Figures are measured usage at list price, good to a few
dollars; turbopuffer and the shared Logfire plan are not counted. There is no
`/costs` page anymore (it redirects to `/stats`).

## admin tooling

### content moderation

Reports and flags land in the review queue at `/moderation`, where written
rules and people decide; moderators' agents use the MCP server in
`next/services/moderation` with their own agent keys. `scripts/delete_track.py`
was written against the legacy database, which no longer exists.

## for new contributors

see the [contributing guide](https://docs.plyr.fm/contributing/) for setup instructions, or use the shared [contribute skill](.agents/skills/contribute/SKILL.md) for AI coding assistants.

## documentation

- **public docs**: [docs.plyr.fm](https://docs.plyr.fm) — for listeners, artists, developers, and contributors
- **internal docs**: [docs/internal/](docs/internal/) — deployment, auth internals, runbooks, moderation

---

this is a living document. last updated 2026-12-21 by the status-maintenance
pass covering December 1–21 (window opened by #3064): the November section,
current focus and known issues moved to `.status_history/2026-11.md`.
