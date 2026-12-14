# plyr.fm - status

Start here for the next agent: [next cutover handoff](docs/research/2026-11-24-next-cutover/README.md).
The project's focus is **next** (`next/backend` zig appview, `next/web` SvelteKit,
`next/app` Expo iOS, `next/core` shared TypeScript), which **is plyr.fm since
December 13** (#3087): plyr.fm and www.plyr.fm are the next web app, api.plyr.fm
is next's api. next.plyr.fm pages 301 to plyr.fm; api.next.plyr.fm and
jams.next.plyr.fm keep serving because they are DIDs. Legacy prod (`backend/`,
`frontend/`, `services/transcoder`) is stopped (machines stopped, databases
suspended, data kept) and gets torn down after a week.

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

`next/` deploys on merge to main (api, web, workers); until December 13 that
meant next.plyr.fm, and since the flip it means plyr.fm. The window report's
`landed` column only sees legacy `just release` tags and `production-fe`
promotes, so it marks next PRs "docs only"; the dates below are merge dates,
and "live" is used only where a PR, the flip-day log or the retrospective says
the change was running on plyr.fm. iOS changes reach phones by an over-the-air
update (JS only) or a TestFlight build (native); the App Store 1.0 is not out.

#### the flip: plyr.fm is next (#3081–#3111, #3087, #3206–#3221, December 1–13)

plyr.fm, www.plyr.fm and api.plyr.fm have served next since **December 13,
about 07:20Z** (#3087, [flip-day log](docs/research/2026-11-24-next-cutover/flip-day.md)).
Legacy's last release was `2026.1201.084142` (December 1; it let plyr.fm mint
its own upload token from an app password, #3073, #3078), and its last frontend
promotes were December 2 (embeds of downloads-off tracks stuck at 0:00, #3099,
answered publicly the same hour) and December 8 (a blank witchsky icon, #3174).
The final pass from prod carried 432 plays, one downloads-off audio file, 59
track links and one unlisted setting; then the legacy Fly machines were stopped,
databases suspended and workflows disabled, with data kept for a week.

Getting there: a dress rehearsal on December 2 and a nightly live rehearsal
(sign-in, upload, jam, like, publish; #3090–#3095, red December 6–9 on stale
checks, fixed #3197, #3198); live checks moved to two dedicated accounts on
pds.plyr.fm, because every check upload from bufo.uk DMed nate through legacy
(#3109), and those accounts are kept out of discovery, search and stats
(#3187); reports for comments and artists (#3106); the AI policy in `/terms`,
four tiers from "AI as a tool, no tag" to removal for impersonation (#3086);
the privacy page says pds.plyr.fm holds plyr's own accounts, not yours (#3196);
the database writer became its own role instead of the branch owner (#3156).
The supporter-gated legacy tracks that were going to be unplayable (D2) come
over by themselves: the audio is copied once into next's bucket, and the
artist's own session moves each track into the space its old gate implied, at
the same address (#3161, #3164, #3166; legacy-gated tracks are owner-only until
then, not a 401, #3118).

After the flip: replaying two weeks of real links found 10 artists with tracks
but no profile record, who now get a page, and name-only legacy albums that now
redirect to the artist (#3211); bios, album names and descriptions longer than
next's limits are read shortened, with projection version 9 re-reading every
repo (#3215–#3217); old api.plyr.fm paths that still got traffic redirect to
their XRPC methods, with a migration guide (#3219–#3221); the `plyrfm` SDK, CLI
and read-only MCP moved into `next/python` and were ported to next's api
(#3214); docs.plyr.fm is the new docs site on wisp.place (#3130, #3136, #3213).
The re-read made 20 old tracks from jdhitsolutions.com look like 20 uploads in
a day and opened 20 review flags in nine seconds; nothing was hidden, and the
volume rule now counts an upload once, by first sight (#3222). No announcement
post has gone out; nate's only public word is a December 14 reply that "there
will be a long tail of small issues from the recent complete rewrite".

#### the first day: a FLAC album that never finished converting (#3224–#3239, December 13–14)

kyefox.com uploaded a FLAC album on the first day, watched it convert for
hours, could not stop it or start over with MP3s, posted, and filed #3226
("Album upload stuck like Mariah Carey in The Christmas Dimension"). The
[retrospective](docs/internal/retrospectives/2026-12-14-stuck-flac-album.md):
the converter's zig HTTP client reads the clock and CA roots once, at its first
TLS dial; its machine had been up since December 2, the audio worker's
certificate renewed December 11, and every FLAC, WAV, AIFF or Ogg conversion
failed from then on with nothing alerting. #3224 (merged December 14 01:10Z)
re-reads trust per attempt, and hourly in the api; kyefox's upload published at
01:17Z. The rest was making a stuck upload not a trap:

- **stop is a real operation** (#3225): stop a job or a whole album on web and
  iOS, cancel mid-conversion, 12 open uploads per account instead of 2, a busy
  converter means waiting in line without spending retries, and the next track
  uploads while the previous one converts.
- that pipelining failed 7 of 10 tracks in the live FLAC album check, because
  the PDS client won't reserve a record address while another create settles;
  tracks now take turns writing records (#3227; the check then passed, 10 FLACs
  in 41s).
- **outages pause instead of fail** (#3229): abandoned transfers expire after a
  day and unpublished uploads after seven, converter logs and an alert go to
  Logfire, and no backend text reaches the screen: one `PlainError` model and
  one toast store for web and iOS, enforced by a lint.
- replacing a track's audio is a job in the same queue, converted like an
  upload, up to 1.5 GiB, and the track keeps its old audio until the last step
  (#3237); every background job shows as one ring pill with an arc per track
  (#3239). A replacement does not survive a reload yet.

#### moderation: written rules, agent keys, and alerts that say why (#3082, #3153–#3171, December 1–8)

Moderators get a DM for each new report or scan flag (#3082), and alerts and
the queue say what and why, naming a track's maker by artist name (#3153,
#3154). Rules are written down in `rules.toml` as `when` / `do` / `note` /
`mode` (#3165): `on` decides through the same write path as a person and is
undoable, `dry_run` shows what it would do, and anything that fits no rule goes
to a person with one line on what to decide. `gone`, `own_work`,
`already_decided` and, by nate's decision, `mix` are on; `full_copy` is a dry
run; rules never label and never touch an item a person reopened (#3169).
Operators can mint agent keys, and a moderators' MCP server that holds no
credential of its own passes the caller's key through (#3163, #3167, #3168).
herald adds a daily line on what the rules closed (#3171).

#### the iOS app: App Store review gaps, Siri, the lock screen (#3146–#3159, #3180–#3188, #3204, #3223–#3238, December 6–14)

Apple held 1.0 on December 6 with a 2.1 "information needed" request for a
phone recording. #3146 closes the review gaps: report a track, artist or
comment; block an account (`blockedAccounts` on the listener's own
`fm.plyr.preferences` record, applied to every list, shuffle and the queue,
#3152–#3159); delete account, which deletes every plyr.fm record and leaves the
login with its host; buy and support links only on the US storefront. Siri
plays a track, artist, album or playlist (#3180, #3181); a spoken app name
"player F M" made Siri answer that Player FM, a podcast app, isn't installed,
so the spoken name was dropped (#3188). A locked phone now starts the next
track (the audio session was being given up 100ms after a finish, #3182), a
queue that runs out rewinds so lock-screen play works (#3231, #3234), the lock
screen gets a sized cover (#3223), radio listening scrobbles to teal.fm (#3204),
there is an opt-in sleep timer in now playing's ⋯ menu (#3230, #3233), and a
sideways drag on the mini player scrubs (#3238). Text in descriptions, bios and
comments can be selected and copied (#3183, #3184). Real Siri speech and
lock-screen play were checked in the simulator paths only; they need a phone.

#### selling: connect a store, receipts as format / issuer / good (#3119–#3129, #3179, #3200–#3203, December 4–10)

The middle who-can-listen choice is "people you choose", a checklist (bought
it, support you, anyone signed in, people you name); "bought it" lists the
products in the artist's connected stores, and get paid has a connect-a-store
flow (#3119, #3121). A listener who can't play a bazaar-sold track gets a buy
button to the product's storefront page (#3129). A rule can name a bazaar item
as well as a product, so a single opens for buyers of the single or the album
(#3200, #3201, from Alex's agent run, following bazaar's handbook on items and
products), and the rule is now `format` / `issuer` / `good` with a temporary
read of the old shape (#3202, #3203). Artists can drive setup from their own
agent with a published skill and a `plyr-artist` helper that asks for exact
scopes; plyr.fm runs no agent (#3179, #3191–#3193). Still switched on per
artist (`RECEIPT_ARTISTS`); plyr.fm checkout is "coming soon".

#### AI preferences live in the account (#3116, #3117, December 2)

The atlas reads each artist's `community.lexicon.preference.ai` record from
their PDS before embedding and leaves out, and deletes vectors for, anyone
whose `embedding` resolves to deny; an override naming plyr.fm beats one for
the track collection, which beats the global default, the precedence Nick
Gerakines' April write-up of the record left open (#3116). The listener's
hidden tags moved to an `fm.plyr.preferences` record on their own PDS with a
"show AI-made tracks" switch (#3117). Writing the shared record from plyr.fm
settings waits on a mockup.

#### smaller, December 1–14

- **spaces**: the syncer's client attestation got a post-deploy live check
  (#3072–#3076), sign-in always asks for space permissions (#3176), and the
  permissioned spaces special episodes were published and corrected against
  primary sources (#3077, #3079, #3080); the status podcast publishes straight
  to plyr's PDS (#3084). pds.plyr.fm runs zds 0.27.0 (#3178).
- **images**: covers and avatars are requested at the size they're drawn and
  cached at the edge; a 96px cover took 160–420ms before (#3132, #3133).
- **listening**: keep playing is on by default, signed out too, starting from
  top tracks (#3172); likes count per track, not per version (#3147, #3148);
  comments share one design on web and iOS and fold repeated emoji (#3150);
  failed plays say why on the row and are reported to Logfire (#3120, #3126,
  #3141, #3145); featured artists show on track pages (#3122); signing in again
  keeps teal.fm (#3189); web create account (#3161); parfait.social joins "open
  profiles in" (#3212); the atlas splits coarse sounds (#3210).

### November 2026

See `.status_history/2026-11.md` for detailed history. Headlines: next went
from a read-only zig appview (November 2) to a client people could try, with
the web client moved back to Svelte on November 14 (#2650) and announced as
next.plyr.fm on November 25; the `at:space/` wire form, who can listen in edit
track, and plyr's own PDS at pds.plyr.fm (#3012–#3062); next's own labeler at
moderation.plyr.fm and herald (#2794–#3050); support and buy links, then the
bazaar receipt pilot (#2795, #3051, #3052); opt-in remembered sign-in (#3058,
#3059); legacy prod's last month of small releases.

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

**the long tail after the flip**: plyr.fm has been next since December 13.
Left from [flip-day](docs/research/2026-11-24-next-cutover/flip-day.md): the
legacy teardown after the week (machines are stopped, databases suspended, data
kept), the OTA half of #3087 once an installed build registers the `fm.plyr`
scheme, the leaflet `parts.page.mention.service` record, and the announcement
(with Alex's album). Reports from real use come first; #3226 is still open
after its fixes. Standing rules: next deploys on merge and that is now
production, so the live checks after each deploy are the gate; lexicon changes
need nate's review; PRs are titled by area, never `next:`. Open decisions: the
tangled move (`tangled-move.md`) and the rest of plan.md section 5 (retirement
set, Logfire and EAS plans).

**the iOS 1.0**: held by Apple's 2.1 request for a phone recording (December
6). The review gaps are closed in code (#3146); Siri and the storefront module
are native and need a TestFlight build, and real Siri speech and lock-screen
play have not been checked on a phone.

**uploads as background jobs**: the stuck-album work (#3224–#3239) is merged.
Open: a replacement or a small MP3 going straight to the PDS can't be
interrupted mid-blob, a replacement doesn't survive a reload, and any
long-lived zig HTTP client has to refresh its TLS trust.

**private media on permissioned spaces**: the contract is the reference PDS's
0.6.0 release and Proposal 0016, in developer beta since December 1 (poe's
atmosphere dispatch that day puts promotion to everyday users in early 2027).
plyr reads spaces as itself by client attestation (#3071). #2574 (the alpha's
names) is the next protocol move; "people you name" per track needs a per-track
memberspace and a new scope (deferred in #3026).

**selling and support**: stores are switched on per artist; plyr.fm checkout
and Atmosphere Money paywalls are open; the voice-note sheet waits on its
mockup (#3053).

**moderation**: `full_copy` is still a dry run; AI upload scan budgets (#3000)
are in progress; the review queue has rules and an MCP but the DMCA surface is
unchanged.

### known issues

- **everyone signs in once more after the flip** (December 13, accepted). Installed iOS builds keep signing in through next.plyr.fm's native client until a build registers the `fm.plyr` scheme; their share links already say plyr.fm.
- **the flip has not been announced**; nate's December 14 reply expects a long tail of small issues and asks for reports.
- **conversions failed silently for two days before the flip** (December 11–14, [retro](docs/internal/retrospectives/2026-12-14-stuck-flac-album.md)): fixed by #3224, and the converter now alerts (#3229), but the worker's own logs still go only to Cloudflare.
- **stop cannot interrupt a blob upload in flight** (#3225), and a replace-audio job is lost on reload (#3237).
- **Bluesky-hosted accounts cannot play private tracks** (#3024): their host answers `getDelegationToken` with 501, and the player says so. Only hosts with permissioned spaces can: zds, and the reference PDS since 0.6.0.
- **remember me helps only where the host remembers approvals** (#3059); sessions are pinned to a signing key the deploy creates once and must never replace. Remembered sign-ins made on next.plyr.fm ended with the flip.
- **decoder changes need a `projection_version` bump** or unchanged repos are never re-parsed (#2972); a bump re-reads every repo, which is what tripped the volume rule (#3222).
- **web has no blocking** (iOS does, #3146); keep playing on web skips blocked accounts (#3177), but lists and comments don't.
- **receipt rules still read the old `{provider, storefront, product}` shape** (#3202) until whereditgo.diamonds' six rules are rewritten; the bazaar verifier accepts both curves and both digests because the runbook and the records disagree (#3052).
- **the settings service still stores a `hiddenTags` column** nothing reads (#3117).
- **66 tracks lost their PDS blob to legacy's edit bug** (#1904): the "move audio that isn't on your PDS onto it" prompt (#2924) is the repair path.
- **the iOS lock-screen scrubber cannot be dragged in the web app** (#1870); the native app has its own lock-screen controls.
- **the review queue and the DMCA surface** (#1715): the site publishes neither notice requirements nor a counter-notice procedure, and there is no repeat-infringer count.
- **copyright spend is not on the live cost feed**: osprey calls AuDD and Claude directly (#2962, #2984), untracked.
- **on next's baseline**: six authored-record tests fail under ReleaseFast (#2452); Chromium cannot play ALAC-in-m4a radio tracks (#2427).
- legacy's known issues ended when legacy prod stopped; the list is in `.status_history/2026-11.md`.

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
- `next/web`: SvelteKit static build on Cloudflare Pages (plyr.fm), deploys on merge to main; an edge worker for link previews and oembed; browser-owned OAuth, DPoP and PDS writes; optional confidential-client assertions from the api
- `next/app`: Expo / React Native, iOS and Android only, native OAuth, expo-audio, Voice Memos share extension, background uploads, OTA JS updates from CI, TestFlight builds from nate's mac
- `next/core`: plain TypeScript shared by both clients (api client, PDS writes, queue and sync, Jams, play accounting, upload queue, access rules, space addresses, notes); no UI framework, no platform code
- `next/services`: jams coordinator (jams.next.plyr.fm), the space-stream consumer, osprey (copyright and image rules), herald (moderation.plyr.fm posts), moderation (written rules and the moderators' MCP), processing (the audio converter); audio and image workers on Cloudflare with R2
- `next/python`: the `plyrfm` SDK, CLI and read-only MCP (#3214); `next/artist-agent`: the setup skill and helper for artists' own agents; `next/docs`: docs.plyr.fm on wisp.place
- `infrastructure/pds`: plyr's own zds PDS at pds.plyr.fm (Fly, ord, 3 GB volume, R2 backups), home of the plyr.fm account and, next, moderation.plyr.fm

**legacy prod** (stopped December 13; served plyr.fm / api.plyr.fm until then)
- Python 3.11+ / FastAPI on Fly, Neon Postgres, Cloudflare R2, docket on Redis, Logfire, ATProto OAuth 2.1 with HttpOnly sessions
- SvelteKit 5 frontend on Cloudflare Pages; `services/transcoder`; `plyr-radio` sister-radio adapter (one Fly machine)
- ships only via `just release` / `just release-frontend-only`; see `docs/internal/deployment/environments.md`

**what's working on plyr.fm** (the legacy checklist as of October 31 is in `.status_history/2026-10.md`): browser- or app-owned OAuth with multi-account and opt-in remembered sign-in; upload (resumable, large, lossless original on the PDS, background on iOS, from Voice Memos), replace audio, who can listen, albums, playlists and covers on the PDS; player, queue with play-next and drag, personal queue sync, Jams, radio, embeds, timed comments, likes, imported play counts, stats, atlas, search, tags, suggestions; moderation (own labeler, reports and review queue, osprey, herald); support and buy links and the bazaar receipt pilot.

**deployment URLs**
- plyr.fm: https://plyr.fm, https://api.plyr.fm (also https://api.next.plyr.fm), https://jams.next.plyr.fm, https://pds.plyr.fm, https://docs.plyr.fm
- next.plyr.fm: 301s to plyr.fm, except the native client document installed iOS builds sign in with
- legacy staging: https://stg.plyr.fm, https://api-stg.plyr.fm (stopped, to be deleted)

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

this is a living document. last updated 2026-12-14 by the status-maintenance
pass covering December 1–14 (window opened by #3064): the November story
sections and the pre-flip current focus and known issues moved to
`.status_history/2026-11.md`.
