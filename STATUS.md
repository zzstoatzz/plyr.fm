# plyr.fm - status

Start here for the next agent: [next cutover handoff](docs/research/2026-11-24-next-cutover/README.md).
The project's focus is **next** (`next/backend` zig appview, `next/web` SvelteKit,
`next/app` Expo iOS, `next/core` shared TypeScript), live at next.plyr.fm and
api.next.plyr.fm. Legacy prod (`backend/`, `frontend/`, `services/transcoder`) is
being retired: next takes over the plyr.fm domains at the flip, then prod is torn
down. As of November 30 the flip has not happened: plyr.fm and api.plyr.fm still
serve legacy prod.

Older: the [November 12 daily-driver checkpoint](docs/research/2026-11-12-next-daily-driver-checkpoint.md)
and the November 4–12 checkpoint sections as STATUS.md carried them, now in
`.status_history/2026-11.md`.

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

### November 2026

The November 4–12 checkpoint sections (daily-driver work, phone client and
account state, personal queue sync, Jams verification, rewrite inventory) and
the November 5 arcs are in `.status_history/2026-11.md` verbatim. What follows
is the month grouped by story. `next` work lands on next.plyr.fm on merge
(api since #2316, web since #2877); it is not production. Legacy prod ships
only through `just release`, and the November releases are listed at the end.

#### the rewrite: next, from a read-only appview to a client people can try (#2280–#3001, November 2–25)

Next started November 2 as a read-only zig appview with its own Svelte front
(#2280, #2281): the client writes records to the PDS itself (playlists #2283,
uploads and PDS-blob playback #2284), a blob mirror verifies PDS audio by CID
into R2 (#2285, #2286), ingest reads jetstreams instead of the relay firehose
(#2292), gated audio lives on Spaces with plyr as managing app (#2293, #2294),
and the real `fm.plyr.*` records are indexed and written (#2299). Everything
moved under `next/` on November 3 (#2291). The same day the Svelte client was
replaced by one Expo / React Native app for iOS, Android and web (#2331); Jams
came back on Spaces plus Redis (#2335, #2338, #2422, #2423), radio and the
embeds were ported (#2343–#2347), play accounting became transactional
receipts counted on actual listening (#2363–#2366), and one account's queue
synchronized across clients (#2447–#2453). November 11–12 ported production's
look and lowercase voice, a dock that morphs into Now Playing under the finger,
and queue and settings in Postgres behind one service-auth permission
(#2459–#2484), then a daily-driver push: resumable large uploads (a 1.5 GiB
cloud fixture, #2517, #2531, #2535), audio replacement, private publishing and
playback, albums, canonical playlist order, owner deletion of private tracks
(#2490–#2544). November 13 built the iOS app into the existing `fm.plyr` App
Store slot (#2564), shared recordings from Voice Memos into upload (#2599),
kept iOS uploads moving in the background (#2602–#2606), rewrote space access
around policy records (#2584), let artists close a track, album or playlist
(#2587, #2588), and moved next-only NSIDs to `fm.plyr.next.*` (#2595).

On November 14 nate reversed the November 3 client decision (#2650): the web
client moved back to **Svelte**, Expo stays for iOS and Android only, and both
share a plain-TypeScript `next/core`. The reasons are in the issue: 31 `.web.ts`
files already had native twins, Now Playing had been built twice across about
18 PRs, and the desktop redesign was web-only work done inside React Native.
The Svelte client was rebuilt in a day and a half (#2651–#2687) and took over
next.plyr.fm on November 15 (#2687). After that the month was parity and
polish on both clients: desktop home, library and immersive artist, album and
playlist pages (#2613–#2619, #2879, #2883, #2887), timed comments on the
scrubber (#2640, #2641, #2835), play next, long-press track menus and
hold-to-drag queues (#2775, #2777), track suggestions and a listening-room
queue (#2801, #2806), teal.fm scrobbling as an account preference (#2737,
#2739, #2749), over-the-air JS updates and TestFlight from CI (#2765, #2774,
#2897, #2978), upload with who-can-listen in the form (#2784, #2786, #2842,
#2937), a track published the moment its audio can stream (#2812, #2813), link
preview cards and oembed from the edge worker (#2838, #2841, #2843), radio on
the zig api (#2840–#2847), covers from plyr's own image worker (#2880), the
atlas from next's database on web and iOS (#2950, #2952, #2993, #2995), stats
for everyone or any artist (#2947, #2996), short `trk_`/`alb_`/`pls_` links
(#2999), `/terms`, `/privacy`, robots, sitemap and old page redirects (#2956),
and an `/llms.txt` describing the XRPC catalog (#2979). The read API became
XRPC only: `/v1` reads became `fm.plyr.unspecced.*` query methods (#2773,
#2802, #2803, #2809).

Next came off legacy prod at runtime on November 23: embeds, radio plays and
iOS sign-in stopped calling api.plyr.fm (#2949); osprey calls AuDD and Claude
directly (#2962, #2984); next stopped pulling prod's labels (#2987); the only
remaining readers of prod are the read-only cutover workflows, a daily catalog
diff (#2966–#2973; next indexes 1368 of prod's 1389 tracks) and the play-count
import (#2850, #2852). The zig api answers production's `/audio`, `/tracks`
and `/oembed` links (#2958) and already accepts the `https://plyr.fm` origin
(#2977). The [cutover handoff](docs/research/2026-11-24-next-cutover/README.md)
(#3001, November 24) lists what is left for flip day. plyr.fm announced
next.plyr.fm on November 25 ("faster, cheaper backend more aligned w atproto
ethos, more performant UI and native app clients, fun discovery mechanisms like
next.plyr.fm/atlas") and named the open items: atmosphere.money paywalls,
contributor and moderation docs, and an improved MCP.

#### private tracks: the `at:space/` wire form, who can listen, and plyr's own PDS (#3012–#3062, November 24–30)

zds 0.18.3 (live on zds.zzstoatzz.io and pds.zat.dev since November 24) takes a
space only as `at:space/{did}/{type}/{skey}`; the old `at://{did}/space/...`
form gets `400 Invalid space URI`. nate's own closed track said "your account
cannot access this track" while he was signed in, because the first step, his
own PDS asked for a delegation to his own space, failed. Next converts at the
PDS edge only (#3012: records, track ids, policies and the index keep the form
they were published with, since lexicon changes wait for cutover), the space
consumer and space-stream speak it too (#3018, #3019), and the legacy backend
got the same port (#3057, prod `2026.1130.052948`), after its live zds upload
test had been blocking every legacy PR (#3054). poe's atmosphere dispatch of
November 16 dated the permissioned spaces public beta for December 1; the
primary source is Bluesky's reference PDS, which merged spaces into main and
released them in `@atproto/pds` 0.6.0 and `@atproto/space` 0.1.0 on November 30
(bluesky-social/atproto #6031, `209184efa`), and zds follows that release since
December 1 (zds `d7b8f80`); Tom Scanlan's write-up of
the November 12 alpha describes the same break other apps absorbed.

Who can listen now lives in edit track on web and iOS as one section where each
choice is also where the track lives: **everyone** (the public repo),
**supporters & buyers** (public listing, audio in the managed space, ways in as
`fm.plyr.policy` rules), **only you** (the whole record in the private
memberspace, no public record). Moves keep the rkey so links and likes survive,
write the new copy before removing the old, and a title edit never rewrites
policies (#3026, #3029; the people picker page #2936, #2957; live checks
#3013–#3017, #3027, #3028). A closed track links to sign-in and comes back; a
listener whose host answers `getDelegationToken` with 501 (a Bluesky-hosted
account) is told their hosting provider doesn't support private tracks yet
(#3024). Timed comments are invited only when the artist opts in (#2761, #2762).
A takedown closes the gated space and artists can remove a reader (#2817).

plyr now runs its own zds PDS at **pds.plyr.fm** (zds v0.25.0, spaces on,
invite-only, hosted handles under `.pds.plyr.fm`, about $3.19/month; #3055,
litestream and blob backups to R2 #3056). The plyr.fm account moved there on
November 30 06:55Z (its DID document names pds.plyr.fm; #3061), which unblocks
the space consumer, whose delegation requests the Bluesky host answered with
501; it still needs an app password minted on the new host.
pds.plyr.fm wears plyr.fm's own look: a skin published over atproto as a
`dev.zat.skin` record in the plyr.fm account, which the server reads by
`at://` uri (#3063, source in `infrastructure/pds/skin`). A CSS change goes
live within ten minutes of republishing the record, with no deploy.
#3053 adds the core for a voice note: one `fm.plyr.track` in a plyr-managed
space with one `members` policy naming the recipient; nothing calls it yet.

Audio is now served as what its bytes are (#3020–#3022): Jonesy's "Merch Shop"
was a WAV named `.m4a`, served as `audio/mp4` with `nosniff`, so Chrome played
it and Safari and iOS refused. The audio worker sniffs on write, heals old
objects on first read, and clients label the PDS blob, the origin copy and the
record's `fileType` by the bytes. A lossless upload's original now stays on the
artist's PDS beside the mp3 (#2920, after a tester's wav landed nowhere on
their PDS), and a signed-in prompt moves audio that isn't on your PDS onto it,
covering woody.fm's Bog Bender, prod-era plyr.fm-storage tracks and records
whose blob the PDS no longer serves (#2924 web, #2925 iOS).

#### moderation.plyr.fm: next's own labeler, and an account that says what it did (#2794–#3050, November 19–30)

Next has its own moderation log with reports and operator decisions (#2794), a
report-a-track flow and a review queue (#2797), an osprey rules worker for
copyright plays-through (#2798), and its own labeler with signed labels,
`queryLabels` and a signing key created once by the deploy (#2796, #2799);
labels stream at `subscribeLabels`, numbered past prod's (#3037), and the stream
replays from the start without a cursor (#3049). ewan's November 15 devlog of
taking a labeler end to end is the same checklist. Covers are checked against
plyr's image policy, including every existing one (#2916, #2918, #2919), tracks
written straight to a PDS are scanned (#2914), and AI upload scan budgets are in
progress (#3000). A new `next/services/herald` runs every ten minutes: labels,
withdrawn labels and removals from discovery are posted from moderation.plyr.fm
within about ten minutes (actions, never suspicions; a later action replies
under the earlier post), and a daily digest lists new uploads anyone can play,
with a generated cover card (#3036, #3038, #3039, #3048). The labeler itself
moved to moderation.plyr.fm: a page on next signs in as that account asking
only `identity:*` and submits a PLC op that changes only the label key and the
labeler endpoint (#3040–#3042, #3044); carried-over labels were re-signed
(#3046) and the labeler redeclared (#3049, #3050). The DID document checked on
November 30 names `https://api.next.plyr.fm` as the labeler, so Bluesky reads
next's labels now. That is live for everyone, ahead of the web flip.

#### selling music: links, then receipts (#2795, #3051, #3052, November 19–30)

Artists can set one support link and a buy link per release (#2795, #2845,
#2849); a buy link is a link only, no price or currency (#2869); a track closed
to you lists every way in with a note that buying elsewhere doesn't unlock it on
plyr yet. On November 30 the first verifiable way in landed: an experimental
`fm.plyr.unspecced.receipt { provider, storefront, product }` rule, set as a
policy's rule through the open union (nate's condition: unspecced, so
`fm.plyr.policy` is unchanged), a provider registry switched on per provider and
per artist (#3051), and a bazaar verifier that finds a
`diamonds.whereditgo.bazaar.purchase.receipt` in the reader's repo and accepts
it only when a key in the storefront's DID document signed its seven fields
(#3052), following bazaar's November 26 third-party integration write-up. It is
piloted for Alex's two accounts (whereditgo.diamonds, darkhart); the records
won over the runbook (bazaar's live key is P-256, the digest joins `uri|cid`
lines). No artist setup UI or "buy on bazaar" button yet. Atmosphere Money
stays on the existing supporter/purchase rules.

#### remember me: an opt-in confidential client (#3058, #3059, November 30)

Next is a public OAuth client, so every PDS shows the approval screen on every
sign-in. "Remember me for faster sign-ins" is an off-by-default per-device
setting that signs in as a confidential client: the api signs short-lived
`private_key_jwt` assertions (`/oauth/jwks.json`, `/oauth/client-assertion`,
origin-pinned, rate-limited, audience validated against the authorization
server's metadata) and never sees a token, code or DPoP key; the browser keeps
those and still writes to the PDS itself. Verified end to end against a local
zds with remembered consent: first confidential sign-in shows one screen, the
next shows none. The signing key is created once and never replaced, since
servers bind each session to the key that started it (HappyView's 2.14 notes
describe the same hazard). Merged; it helps only on hosts that remember
approvals for confidential clients.

#### legacy prod in November (releases `2026.1102.163235` → `2026.1130.052948`)

Legacy got small, deliberate changes. November 2: the year-one episode
rewritten around the people (#2257–#2259); delete in the edit modal everywhere
(#2260); telemetry stopped recording every SQL query and made browser forwarding
opt in (#2262–#2265); album edit as one save with the plylst link on by default
(#2270), then a dialog with a live preview (#2271, `2026.1107.011947`).
November 7: the compact embed layout for phones (#2297) and cover art on the
artist's PDS as `imageBlob` on `fm.plyr.track` and `fm.plyr.list` (#2306). November 15: AddLine's upload pause was lifted (#2685,
`2026.1115.064451`). November 21: the teal.fm now-playing status follows the
player, set on play, re-set after a seek, ended on pause, never for private,
unlisted or gated tracks (#2822, `2026.1121.015725`, minutes after nate's reply
that prod didn't do it yet). November 22: the radio adapter pin that lets
`plyr-radio` read next at cutover (#2848; deploying it is a flip-day step) and
metrics export to Logfire switched off (#2853). November 24: caleb asked for a
home-screen icon on Bluesky; legacy had never linked an `apple-touch-icon`, so
iOS showed a page screenshot (#3003, #3005, frontend promotes 05:10Z and
05:25Z). November 30: the `at:space/` wire form (#3057). The later releases
also carried next-only PRs, since next lives in the same repository; a release
tag on a next PR does not mean it changed plyr.fm.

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

**the cutover** ([handoff](docs/research/2026-11-24-next-cutover/README.md),
[flip-day](docs/research/2026-11-24-next-cutover/flip-day.md)): next is off
prod at runtime, the compat routes and redirects exist, monitoring alerts to
discord, and the labeler already serves Bluesky from next. Left for flip day,
in order: promote next's Neon branch to its own project (every connection
string changes at once); the iOS release build with `EXPO_PUBLIC_SITE_URL=https://plyr.fm`
and scheme `fm.plyr`, submitted to App Store review before the web flip; DNS
for `plyr.fm`, `www` and `api.plyr.fm` (cert first, lower TTLs ahead); prod
freeze, the final play-count and catalog imports, the `plyr-radio` deploy,
smoke, and the announcement that everyone signs in once more. Open decisions:
the tangled move (four questions in `tangled-move.md`), what to tell artists
whose supporter-gated legacy tracks stay unplayable on next (D2), the rest of
plan.md section 5 (retirement set, rollback window, dropping the legacy SDK/MCP
and dev tokens, Logfire and EAS plans). Standing rules: next never depends on
legacy prod; prod ships only via `just release`; lexicon changes wait until
after the cutover and then move to a new NSID wholesale (don't publish schema
records yet; `fm.plyr.next.*` survives because space URIs are baked into
records); next has no users, so next-only deploys, OTAs and TestFlight builds
ship without a hold, and lexicon changes need nate's review.

**private media on permissioned spaces, tracking the December 1 public beta**:
the contract is the reference PDS's 0.6.0 release (November 30, bluesky-social/atproto
#6031) and Proposal 0016; zds follows it since December 1 (zds `d7b8f80`). next
and legacy both speak `at:space/` at the PDS edge (#3012, #3057) while stored
records keep the old form; #2574 (the November 12 alpha's names, which 0.6.0
kept: `authorizeSpaceSync`, `atproto-space-commit`, typed `listWriters`) is the
next protocol move. The space consumer cannot read with an app password: zds
refuses app passwords on every space method (zds `ae856bb`, November 29), and
0.6.0 lets a space host require a client attestation verified against the
OAuth client's published JWKS, so plyr reads as itself, not through a user's
sign-in (#3061, #3068 still use user credentials). "People you pick" per track needs a per-track memberspace and a new
scope (deferred in #3026). Legacy's member-private and playback Spaces stay as
documented in [private media](docs/internal/architecture/permissioned-private-media.md)
and [protected public audio](docs/internal/architecture/protected-pds-audio.md)
until the flip.

**selling and support**: the bazaar pilot needs an artist setup UI (mockup
first) and the listener's "buy on bazaar" button once bazaar's product page
links are known (#3052); Atmosphere Money paywalls are the announced open item
(November 25); the voice-note sheet waits on its mockup (#3053).

**moderation on next**: AI upload scan budgets (sampled AuDD scans, per-account
and global daily budgets; over-budget tracks stay out of discovery until
scanned; an `ai` tag is disclosure, never an exemption) are in progress (#3000).
Renewed contributor and moderation docs and an improved MCP are the other two
announced open items.

### known issues

- **plyr.fm has not flipped**: as of November 30 plyr.fm and api.plyr.fm serve legacy prod; next.plyr.fm is the client people can try and it has no users of its own yet. Everyone signs in once more at the flip (accepted).
- **Bluesky-hosted accounts cannot play private tracks** (#3024): their host answers `getDelegationToken` with 501, and the player now says so instead of blaming the account. Only hosts with permissioned spaces can: zds, and the reference PDS since 0.6.0 (released November 30).
- **the space consumer cannot read spaces yet** (#3061, #3068): it was built to read through a user credential, but zds refuses app passwords on every space method (zds `ae856bb`, November 29) and the 0.6.0 contract has the space host check the app itself (client attestation against plyr's published JWKS). A new app password would not fix it.
- **remember me helps only where the host remembers approvals** (#3059): the reference PDS and zds's remembered-grants branch do; sessions are pinned to the signing key, which the deploy creates once and must never replace.
- **supporter-gated legacy tracks are unplayable on next for everyone** (D2): next never reads prod's private bucket, so artists re-upload or re-close them with next's policies; what to tell those artists is open.
- **next indexes 1368 of prod's 1389 tracks**: the remainder is explained in plan.md section 0 (M6). Decoder changes need a `projection_version` bump or unchanged repos are never re-parsed (#2972).
- **the bazaar verifier's runbook disagrees with its records** (#3052): the live key is P-256 (runbook: ES256K) and the item digest joins `uri|cid` lines (runbook: sorted CIDs); the verifier accepts both curves and tries both digests, and the signature decides. Piloted for two accounts only.
- **legacy's live zds test has no credentialed CORS for plyr's own PDS** (#3054): blocked every legacy PR until #3057; the CORS half is still open.
- **an owner-only work's public PDS record still names it** (#2245, legacy, October 29): retracting or privately republishing it is a decision not made. On next, "only you" puts the whole record in the private memberspace (#3026), so new uploads don't have this.
- **66 production tracks lost their PDS blob to the edit bug** (#1904, August 22): the audio exists in R2. Next's "move audio that isn't on your PDS onto it" prompt (#2924) is the first repair path that doesn't write on anyone's behalf: it re-uploads from a copy whose hash matches the CID.
- **legacy's moderation stream fixes are still open PRs** (#2153–#2155, October 16), along with #2199 (stalled R2 reads) and #2230 (signed-out hidden tags). Next's labeler replays from durable events (#3049); these matter only until the flip.
- **the iOS lock-screen scrubber cannot be dragged in the web app** (#1870): unchanged on legacy and on next web; the native app has its own lock-screen controls (#2508) and sidesteps it.
- **the review queue and the DMCA surface** (October 2, #1715): 33 subjects awaited a call at the last recount; the site publishes neither notice requirements nor a counter-notice procedure, and there is no repeat-infringer count. Next's moderation log records operator decisions (#2794); the queue itself has not been re-triaged.
- **copyright spend is not on the live cost feed**: AuDD and Claude image checks are untracked, and next's osprey now calls both directly (#2962, #2984).
- **on next's baseline**: six authored-record tests fail under ReleaseFast (#2452); Chromium cannot play ALAC-in-m4a radio tracks (#2427); nothing but next's three Logfire alerts says when a workflow on main is red.
- the long legacy list (Blacksky's `repo:?` shim, the JAX colo, the broker proof that does not pin its payer record, `/rest` defects, the PDS picker, test-database sharing, the transcoder's fail-open auth, CORS with credentials, the firehose station's fallback, unordered comment and list updates, dead tracks, the reconciliation script, unscannable tracks, review-item notes, `/costs` and Cloudflare, iOS PWA audio) is in `.status_history/2026-11.md` verbatim. Each stays true on plyr.fm until the flip and goes away with it, since next shares none of that code.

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

**next** (the focus; see `next/AGENTS.md` and the cutover handoff)
- `next/backend`: zig appview on Fly (`plyr-api-zig-canary`, sjc, near Neon), Postgres (Neon, a branch of `plyr-stg` until the db move), Redis for queues and Jams, verified PDS projections from jetstreams, XRPC read methods under `fm.plyr.unspecced.*`, labels, policies, receipts, Logfire traces
- `next/web`: SvelteKit static build on Cloudflare Pages (next.plyr.fm), deploys on merge to main; an edge worker for link previews and oembed; browser-owned OAuth, DPoP and PDS writes; optional confidential-client assertions from the api
- `next/app`: Expo / React Native, iOS and Android only, native OAuth, expo-audio, Voice Memos share extension, background uploads, OTA JS updates from CI, TestFlight builds from nate's mac
- `next/core`: plain TypeScript shared by both clients (api client, PDS writes, queue and sync, Jams, play accounting, upload queue, access rules, space addresses, notes); no UI framework, no platform code
- `next/services`: jams coordinator (jams.next.plyr.fm), the space-stream consumer, osprey (copyright and image rules), herald (moderation.plyr.fm posts); audio and image workers on Cloudflare with R2
- `infrastructure/pds`: plyr's own zds PDS at pds.plyr.fm (Fly, ord, 3 GB volume, R2 backups), home of the plyr.fm account and, next, moderation.plyr.fm

**legacy prod** (plyr.fm / api.plyr.fm until the flip)
- Python 3.11+ / FastAPI on Fly, Neon Postgres, Cloudflare R2, docket on Redis, Logfire, ATProto OAuth 2.1 with HttpOnly sessions
- SvelteKit 5 frontend on Cloudflare Pages; `services/transcoder`; `plyr-radio` sister-radio adapter (one Fly machine)
- ships only via `just release` / `just release-frontend-only`; see `docs/internal/deployment/environments.md`

**what's working on next.plyr.fm** (the legacy checklist as of October 31 is in `.status_history/2026-10.md`): browser- or app-owned OAuth with multi-account and opt-in remembered sign-in; upload (resumable, large, lossless original on the PDS, background on iOS, from Voice Memos), replace audio, who can listen, albums, playlists and covers on the PDS; player, queue with play-next and drag, personal queue sync, Jams, radio, embeds, timed comments, likes, imported play counts, stats, atlas, search, tags, suggestions; moderation (own labeler, reports and review queue, osprey, herald); support and buy links and the bazaar receipt pilot.

**deployment URLs**
- next: https://next.plyr.fm, https://api.next.plyr.fm, https://jams.next.plyr.fm, https://pds.plyr.fm
- legacy production: https://plyr.fm, https://api.plyr.fm
- legacy staging: https://stg.plyr.fm, https://api-stg.plyr.fm (to be deleted after the db move)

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

The [November 12 checkpoint](COSTS.md#november-12-daily-driver-cost-checkpoint)
put combined Fly and Cloudflare estimates at $58.28/month, $16.79 of it next,
with Postgres, copyright and AI processing still unreconciled. Since then next
added its own image worker, osprey's direct AuDD and Claude calls, herald, and
pds.plyr.fm (about $3.19/month). [vendors.md](docs/research/2026-11-24-next-cutover/vendors.md)
lists every vendor and what survives the cutover. Next has not yet established
cheaper overall operation while both stacks run; the [live dashboard](https://plyr.fm/costs)
still shows Cloudflare at $0 (#1599).

## admin tooling

### content moderation
script: `scripts/delete_track.py`

usage:
```bash
uv run scripts/delete_track.py <track_id> --dry-run
uv run scripts/delete_track.py <track_id>
uv run scripts/delete_track.py --url https://plyr.fm/track/34
```

## for new contributors

see the [contributing guide](https://docs.plyr.fm/contributing/) for setup instructions, or use the shared [contribute skill](.agents/skills/contribute/SKILL.md) for AI coding assistants.

## documentation

- **public docs**: [docs.plyr.fm](https://docs.plyr.fm) — for listeners, artists, developers, and contributors
- **internal docs**: [docs/internal/](docs/internal/) — deployment, auth internals, runbooks, moderation

---

this is a living document. last updated 2026-11-30 by the status-maintenance
pass covering November 1–30 (window opened by #2256): the November 4–12
checkpoint sections, the November 5 arcs, the legacy current-focus paragraphs
and the legacy known issues moved to `.status_history/2026-11.md`; the October
summary moved to `.status_history/2026-10.md`.
