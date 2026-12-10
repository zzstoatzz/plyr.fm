# plyr.fm - status

Start here for the next agent: [next cutover handoff](docs/research/2026-11-24-next-cutover/README.md).
The project's focus is **next** (`next/backend` zig appview, `next/web` SvelteKit,
`next/app` Expo iOS, `next/core` shared TypeScript), live at next.plyr.fm and
api.next.plyr.fm. Legacy prod (`backend/`, `frontend/`, `services/transcoder`) is
being retired: next takes over the plyr.fm domains at the flip, then prod is torn
down. As of December 7 the flip has not happened: plyr.fm and api.plyr.fm still
serve legacy prod. The iOS app's 1.0 is waiting on App Store review.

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

### December 2026

December 1–7, grouped by story. `next` work lands on next.plyr.fm on merge; that
is not production, and plyr.fm has not flipped. Legacy prod changed twice in the
window: release `2026.1201.084142` (December 1) and the frontend promote of
December 2 00:22Z.

#### an embed stuck at 0:00, and the tracks the flip would have silenced (#3099–#3103, December 1–2)

mu.social reported plyr.fm embeds stuck at the beginning. The track and
collection embeds played `track.r2_url` directly, and a public track whose
artist turned downloads off (or kept its audio only on a PDS) has no `r2_url`,
so the embed mounted no `<audio>` at all; the three newest prod tracks were all
in that state. Embeds now use the same `/audio/{file_id}` path as the main
player (#3099, prod via the frontend promote of December 2 00:22Z; plyr.fm
replied to the report six minutes later). Checking whether next had the same
bug found a worse one: those tracks' records name `api.plyr.fm/audio/…` and
carry no blob, next kept no copy, and after the flip next would have treated
every such URL as supporter-gated and answered 401, about 11 of the newest 100
tracks. nate chose to copy them: a manifest table and an idempotent
`next copy legacy private audio` workflow fetch the playback rendition the way
a listener does and store it by CID (#3100); 33 of 40 copied after #3101 and
#3102, and the last 7, mixes of 117–215 MB, needed the R2 api's 300 MiB limit
(#3103). The copy runs once more on flip day while api.plyr.fm still serves
prod. Lossless originals stay private.

#### a track is its uri, not the version an edit replaces (#3147, #3148, December 7)

"Snow Globe (Cold Take)" showed a filled heart next to 0 likes on iOS: nate's
like named the track at the cid it had before the artist fixed a description
typo, and the appview matched likes on uri and cid. Likes are now counted and
read by track uri everywhere (#3147, migration 0072). That reverses an earlier
call, that likes of an older version must not transfer, made to stop an artist
swapping audio to inherit likes; if that gaming becomes real the answer is to
treat new audio as a new track. #3148 applies the same rule to every read:
playlist and album members stay available after an edit, waveforms and measured
durations are keyed on the audio file, imported tags attach by uri, the web
player and Jams compare uri (no more "the jam track has changed"), and a CI
guard, `check:track-identity`, fails any new read keyed on the version. The cid
still guards writes. This is the September track-identity collision's cousin on
next. Merged; on next only.

#### AI preferences live in people's own accounts (#3116, #3117, December 2)

The atlas builder reads each artist's `community.lexicon.preference.ai` records
from their PDS before embedding, the shared record Nick Gerakines introduced in
April and that Blacksky and Northsky already write; an `embedding` deny leaves
their tracks off the map and deletes their stored vectors. An override naming
plyr.fm beats one for `fm.plyr.track`, which beats the account default (plyr's
own resolution of a case the lexicon leaves undefined); nothing stated means
plyr keeps embedding, and an unreachable account stays on the map until the
next daily run. The listener's side moved too: hidden tags left plyr's settings
service for an `fm.plyr.preferences` record on the listener's PDS, with a "show
AI-made tracks" switch on web and iOS (#3117). Not built: writing the shared
preference record from plyr's settings.

#### the iOS app, readied for App Store review (#3106, #3146, #3149, #3150, December 2–7)

Reporting covers tracks, comments and artists on web (#3106, cutover H2) and
iOS (#3146). iOS also got blocking, stored as `blockedAccounts` on the
listener's own `fm.plyr.preferences` record so any app can honor it (web has no
blocking yet); settings → delete account, which deletes every plyr.fm record in
the account and signs out while the login stays with its host; and buy pills,
the support card and paid ways in shown only on the US App Store storefront
(nate's call: "worldwide, links only in the US"). Build `next-ios/56` carries
them; 1.0 is waiting on App Store review, and the outside-tester TestFlight
steps run from GitHub because nate's mac was offline (#3149). The public
TestFlight link waits on Apple's beta review. Comments are one design on both
clients (#3150): face, name, tappable moment, date, text; ten rows then "show
all"; three or more of the same emoji in the same second fold into one row
("🔥 × 14"). Open: smoother atlas zoom on iOS (#3140).

#### the store pilot got its setup and its buy button (#3119, #3121, #3129, December 4)

The November 30 bazaar receipt verifier had no way to be set up. Artists the
server lists as eligible can now connect a shop under get paid (#3119: a
`stores` account setting and `store_providers` on the artist read), and "who
can listen" has a middle choice, **people you choose**, a checklist: people who
bought it, people who support you, anyone signed in, people you name. "Bought
where?" lists the connected shop's products and writes the receipt rule
(#3121). A listener who can't play a track sold on bazaar sees "buy it on
bazaar / then it plays here" with a button to the product's storefront page
(#3129). Still a pilot for the accounts in `RECEIPT_ARTISTS`; next's docs say
plyr.fm takes no payments and handles no refunds.

#### old-gated tracks, and failed plays that say why (#3118–#3126, #3141, #3145, December 4–6)

nate's "part 1" carried a legacy `signed_in` gate whose audio next never
copied; it was listed for everyone and answered every play with a bare 401.
Every legacy gate without a space is now owner-only (#3118, the cutover's D2):
hidden from public reads, 404 on playback. Owners see a card on the you page,
web and iOS, listing tracks that didn't come over, with upload-again and delete
for the leftover record (#3120, #3124, #3126). A failed play now says why on
the row that was pressed, and a gated play waits for a restoring sign-in.
After Rhythmicon and then Cameron's "Breathe, 1" failed on iOS with nothing
recorded, the app reports every failed play (load, player, startup, seek,
queue) with a short trail of what led there, no account or listener id (#3141,
#3145). Why "Breathe, 1" failed is not yet known; the file itself is fine.

#### cutover readiness (#3071–#3115, December 1–2)

The readiness pass of December 1 (#3081) left a short list and most of it
closed: client code follows `SITE_URL` (#3083); next.plyr.fm keeps its native
client document and redirects pages once plyr.fm is the site (#3085, dormant);
moderators get a DM for new reports and scan flags (#3082, H1); the status
podcast publishes straight to pds.plyr.fm (#3084, F2); the dress rehearsal is
done (#3104) and four live checks run nightly (#3090–#3095), as dedicated
`pds.plyr.fm` accounts so uploads stop DMing nate from legacy (#3109); a tab
open across a deploy reloads into the new build instead of "Internal Error"
(#3115). The space syncer reads as plyr itself by client attestation (#3071),
the mechanism Nick Gerakines' August "Space Access" post describes, with a
post-deploy check (#3072–#3076). Left: the flip PR (#3087, draft), the AI
policy terms (#3086, draft, nate to read), TTLs, the `api.plyr.fm` cert, and
the announcement.

#### smaller

- **images** (#3132–#3135, December 5): next's cover copies took 160–420 ms to first byte against legacy's 22–30 ms, because the worker read the full original before looking for a sized variant and nothing cached in front. The worker now streams the stored variant, `/images/*` is edge-cached, clients ask for the size they draw, and a live check fails any cover more than about twice its drawn size.
- **next docs** (#3130, #3136, #3137, December 5): a small Starlight site with four diagrams and screenshots taken from live next.plyr.fm, hosted on wisp.place as the plyr.fm account; `docs.plyr.fm` keeps serving legacy docs until its DNS moves at cutover. Layout redos are open drafts (#3138, #3142).
- **featured artists** show on track pages (#3122); upload copy lost its storage note and filler (#3143, #3144); the who-can-listen choices stack until they have room (#3139).
- **legacy prod**: plyr.fm may mint its own short-lived upload token from an app password (#3073, prod `2026.1201.084142`), after the old podcast token died with the move to pds.plyr.fm; the follow-up that checks the allowlist before fetching any DID document (#3078) merged after that release and is not in production. #3084 made both unnecessary for the podcast.
- **the spaces special** (#3077, #3079, #3080, December 1): the first special was retracted as factually wrong, the June and October archives were corrected against primary sources, and v3 was published. Daniel Holmgren's December 4 reflection is a primary source for the same history; poe's December 1 dispatch reports the beta opening with Bluesky's own hosts updated.
- pds.plyr.fm runs zds 0.25.0 and wears plyr's skin, a `dev.zat.skin` record (#3063, #3097).

### November 2026

See `.status_history/2026-11.md` for detailed history. Headlines: the rewrite,
next, from a read-only zig appview to a client people can try, with the
November 14 reversal back to Svelte for web and Expo for native (#2280–#3001,
#2650); private tracks on the `at:space/` wire form, who can listen in edit
track, and plyr's own PDS at pds.plyr.fm (#3012–#3062); next's own labeler on
moderation.plyr.fm and the herald (#2794–#3050); support and buy links, then
the bazaar receipt verifier (#2795, #3051, #3052); remember me as an opt-in
confidential client (#3058, #3059); audio served as what its bytes are
(#3020–#3022); legacy prod releases `2026.1102.163235` → `2026.1130.052948`.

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
discord, and the labeler already serves Bluesky from next. The December 1
readiness pass closed H1, H2, F2 and the dress rehearsal (#3082, #3106, #3084,
#3104). Left, in order: the flip PR (#3087, draft until the day); nate reading
the AI policy terms (#3086, draft); lower TTLs and the `api.plyr.fm` cert ahead
of DNS; prod freeze, the final play-count, catalog and downloads-off audio
imports (#3100), the `plyr-radio` deploy, smoke, and the announcement that
everyone signs in once more. No longer blocking: the Neon move needs no
connection-string change and happens at teardown, and the public iOS release
is its own track (1.0 is in App Store review; TestFlight builds keep working
through the flip, which reaches phones as an OTA). nate's December 3 reply
named what is holding the flip: "a couple artist paywall / moderation details". Open decisions:
the tangled move (four questions in `tangled-move.md`), what to tell artists
whose gated legacy tracks are owner-only on next (D2, applied in #3118), the rest of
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
sign-in (#3071, replacing
the user credentials in #3061 and #3068). "People you pick" per track needs a per-track memberspace and a new
scope (deferred in #3026). Legacy's member-private and playback Spaces stay as
documented in [private media](docs/internal/architecture/permissioned-private-media.md)
and [protected public audio](docs/internal/architecture/protected-pds-audio.md)
until the flip.

**selling and support**: the bazaar pilot has its artist setup and the
listener's buy button on next (#3119, #3121, #3129) and is still switched on
per artist; "plyr.fm checkout" is listed as coming soon; Atmosphere Money
paywalls are the announced open item (November 25); buy and support links show
only on the US storefront in the iOS app (#3146); the voice-note sheet waits on
its mockup (#3053).

**moderation on next**: AI upload scan budgets (sampled AuDD scans, per-account
and global daily budgets; over-budget tracks stay out of discovery until
scanned; an `ai` tag is disclosure, never an exemption): the quota layer merged
November 24 (#3000) and the terms that go with it are a draft for nate (#3086).
Reports cover tracks, comments and artists on both clients and reach moderators
by DM (#3082, #3106, #3146); blocking exists on iOS only. Next's docs are a new
site on wisp.place (#3130, #3136); an improved MCP is the remaining announced
open item.

### known issues

- **plyr.fm has not flipped**: as of December 7 plyr.fm and api.plyr.fm serve legacy prod; next.plyr.fm is the client people can try and it has no users of its own yet. Everyone signs in once more at the flip (accepted).
- **Bluesky-hosted accounts cannot play private tracks** (#3024): their host answers `getDelegationToken` with 501, and the player now says so instead of blaming the account. Only hosts with permissioned spaces can: zds, and the reference PDS since 0.6.0 (released November 30). poe's December 1 dispatch reports Bluesky's own hosts updated that day; next has not been re-checked against one.
- **remember me helps only where the host remembers approvals** (#3059): the reference PDS and zds's remembered-grants branch do; sessions are pinned to the signing key, which the deploy creates once and must never replace.
- **gated legacy tracks are owner-only on next** (D2, #3118): next never reads prod's private bucket, so they are hidden from everyone else and their owner sees a "didn't come over" card with upload-again and delete (#3120, #3124, #3126); what to tell those artists is open. Public downloads-off tracks are a different case and were copied (#3100–#3103; 7 long mixes needed the larger limit, and the copy re-runs on flip day).
- **"Breathe, 1" failed to play on iOS and the cause is unknown** (#3145, December 6): the file and the audio worker check out; the app now reports every failed play with a trail, so the next occurrence leaves a record.
- **#3078 is not in production**: the allowlist-before-DID-fetch fix to legacy's app-password mint merged after release `2026.1201.084142`; until a release, prod can be made to fetch a caller-named host's `/.well-known/did.json` (https, fixed path, response never returned).
- **web has no blocking** (#3146, #3150): blocks are a field on the listener's `fm.plyr.preferences` record that only the iOS app writes and honors.
- **next indexes 1368 of prod's 1389 tracks**: the remainder is explained in plan.md section 0 (M6). Decoder changes need a `projection_version` bump or unchanged repos are never re-parsed (#2972).
- **the bazaar verifier's runbook disagrees with its records** (#3052): the live key is P-256 (runbook: ES256K) and the item digest joins `uri|cid` lines (runbook: sorted CIDs); the verifier accepts both curves and tries both digests, and the signature decides. Still switched on per artist (`RECEIPT_ARTISTS`); setup and the buy button exist since December 4 (#3121, #3129).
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

this is a living document. last updated 2026-12-07 by the status-maintenance
pass covering December 1–7 (window opened by #3064): the November story
sections moved to `.status_history/2026-11.md`; December 2026 added.
