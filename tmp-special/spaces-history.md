

===== 2026-05.md =====

**why**: every other playlist app has a private mode. plyr.fm didn't — every playlist was published to the user's PDS and discoverable. needed a privacy story now, but atproto's permissioned-data substrate ("spaces") is in active development upstream and realistically ~end of summer 2026 ([dholms's spec](https://dholms.leaflet.pub/3mhj6bcqats2o), [PDS branch](https://github.com/bluesky-social/atproto/compare/permissioned-data), [tranquil-pds#72](https://tangled.org/tranquil.farm/tranquil-pds/issues/72)). question to answer: build a forward-looking abstraction that mirrors the substrate so storage swaps cleanly later, or take the simplest app-layer shape and decide migration per-feature when the substrate lands?

v1 (#1385) built a full backend `Space` abstraction: new `spaces` / `space_members` / `space_records` tables mirroring the protocol shape exactly (flat member list, no read/write distinction, no tier column), a `plyr-space://` URI scheme that one-line-swaps to `ats://` when the substrate lands, `get_or_create_personal_space` lazy-creating a single-member space on first private playlist, separate `_internal.spaces` module with `can_read` / membership ops mirroring `com.atproto.space.*` XRPC. ~26 tests across spaces + private-playlists. the bet: build the storage interface today so feature code doesn't change when the substrate ships.

**closed in favor of v2** because the substrate timing is uncertain (the upstream PDS branch is ~30 commits but lexicons aren't stable) and the `Space` abstraction was speculative — no second consumer in this PR. drafts and members-only jams would have validated the abstraction but they aren't built yet, and v1's `Space` shape was pinned to today's reading of an upstream spec that's still being revised. shipping the abstraction now bets that the shape we coded against matches what lands later; getting it wrong is more expensive than a v2-to-substrate migration later when the spec is concrete.

#1384 currently classifies private playlists as "may always stay app-layer; degenerate single-user case" against dholms's framing of permissioned data as a *shared social context* primitive. **that framing is too narrow.** the natural product trajectory for a private playlist is "private → selectively shared with a few people" — that's a multi-member permissioned context, exactly what the substrate is for. so the v2 shape isn't a permanent answer; it's the simplest thing that works for the single-user case today, and the substrate is the right home the moment collaborative-playlist UX shows up. #1384's classification table should be updated to reflect that.

**collaborative playlists are the obvious next step**, and they're the trigger for substrate adoption: "private → selectively shared" is a multi-member permissioned context, exactly the shape dholms's spec serves. when that UX shows up, the migration path is to lift `items_json` onto a shared SpaceRecord and add a member list — which is what v1 (#1385) prefigured, minus the speculation about today's lexicon shape. #1384's substrate-time plan column should reflect "yes, when sharing lands" rather than "may always stay app-layer."

`suno` joins `ai` / `ai-slop` in `DEFAULT_HIDDEN_TAGS` (backend `utilities/tags.py` + frontend `preferences.svelte.ts`) so fresh accounts default to hiding it. existing users keep whatever they have — `DEFAULT_HIDDEN_TAGS` only applies to fresh preference rows; existing users add `suno` from the tag filter UI if they want. `/record` now tags voice captures with `voice memo` (space, matches the normalized form) instead of `voice-memo`.

===== 2026-06.md =====

**what shipped (prod)**: a shared `ClientLogo.svelte` renders each mark transparent and traces it with a thin theme-aware **keyline** — four `0.5px` zero-blur drop-shadows at half opacity (light on dark, dark on light). this clears the **WCAG 1.4.11 non-text contrast** bar (3:1) for graphical objects — the standard the white tile was crudely approximating — without recoloring or distorting the marks. first cut (#1608) used a *blurred* halo; it glowed into the negative space of fine marks (blacksky's starburst) and read like defacing the branding, so #1609 swapped the blur for the crisp keyline. validated all five marks (bluesky/blacksky/witchsky/red dwarf/pdsls) against the live icon URLs in both themes. broad app-wide contrast tokenization deliberately deferred — this fixes the one surface where intrinsic-color logos meet the theme background.

#### permissioned-data pivot: the protocol member list was removed (#1573 → PR #1574, June 10)

**why**: the load-bearing caveat made real — the `com.atproto.space.*` design is an *unfinished proposal*, and it moved. Per the upstream thread ([removing the member list](https://discourse.atprotocol.community/t/removing-the-member-list/895)), ZDS removed the protocol-level **member list** from permissioned spaces. Rationale: a space host already fully controls credential minting ("a space host *could* mint a credential for anyone, regardless of if they were on the space member list or not"), so the member list was a false constraint. Access is now decided **dynamically at credential-request time**, and reader/group semantics move **above** the protocol into the application layer (app-defined membership, optionally via community lexicons / federated credential decisions); private-space credentials are owner-only by default.

**what changed for plyr.fm** (PR #1574):
- **audit: we depend on none of the removed surface.** we never read `members`/`isMember` and never called a member-list route (`addMember`/`getMembers`/…); we use only retained substrate methods (`createSpace`, `create/putRecord`, `getBlob`, `getMemberGrant`/`getSpaceCredential`, `listSpaces`). nothing broke, and prod was unaffected (no prod PDS implements the surface).
- **docs/framing-only change**: reframed the already-enforced owner-only access as plyr's explicit **app-layer** policy (not a "single-member" protocol member list) in the playback proxy + `ensure_personal_space` + the design note. recorded that any broader access — label rosters, supporter tiers, shared catalogs — is future plyr **app-layer state** (records in the space), never a PDS member list.

**why**: everything from this arc (visibility refactor + private media + auth/upload resilience) had stacked on staging; released as one deliberate, vetted prod deploy after a backfill dry-run + a Neon restore-point branch.

**what shipped to prod**:
- the **visibility model** (single `Track.visibility` enum) + its migration. backfilled prod exactly as the pre-flight dry-run predicted — 884 public / 20 unlisted / 4 supporters / 0 private (of 908), `support_gate` retained, no reclassification.
- **auth/upload resilience now protects all prod users**: the redis distributed OAuth-refresh lock (#1565 — which fixed a *silent* R2-only blob fallback that had been dropping audio off users' PDSes), PAR retry (#1566), empty-OAuth-error surfacing (#1561), multi-refresh.
- **private media is live but inert on prod** — gated on a PDS implementing `com.atproto.space.*`, which no prod PDS does, so it degrades to exactly today's behavior by design.

#### private media on permissioned spaces — EXPERIMENTAL, in prod but inert (PRs #1557→#1567, issue #1528, epic #1384, June 8–9)

> **⚠️ load-bearing caveat: this is built on an unfinished _proposal_, not a shipped standard.** the `com.atproto.space.*` permissioned-data surface exists only in Daniel Holmgren's permissioned-data diaries (a design still in flux) and in ZDS (`pds.zat.dev`) — the user's own reference PDS implementation. it is **not** in the reference PDS, only ZDS implements it, and the proposal is still changing — it already did once ([member list removed](https://discourse.atprotocol.community/t/removing-the-member-list/895), see the June 10 pivot entry above). the code shipped to prod on June 10, but it is **inert there** — no prod PDS implements the surface, so it activates only for ZDS accounts and degrades to today's behavior for everyone else. must not be presented as a stable feature. #1528 framed this explicitly as a *probe*; #1384 tracks adopting the substrate per-feature *when it ships*. we are deliberately out on a limb to de-risk early — expect to revise as the API firms up.

**why**: prove a minimum-viable private-media workflow on the experimental permissioned-data surface (#1528) — audio that lives in the artist's own permissioned space on their PDS (never plyr's R2), access-controlled, owner-only.

**what works end-to-end on staging** (each step verified against live ZDS via spans):
- **upload**: choosing "private" streams the audio blob straight to the user's PDS blobstore (`com.atproto.repo.uploadBlob`), never R2; the worker writes a `fm.plyr.track` record into the user's `fm.plyr.stg.privateMedia/self` space (`audio_storage='pds'`, no R2 copy).
- **visibility model**: a single `Track.visibility` enum (`public|unlisted|supporters|private`) replaced three overlapping booleans (#1557). private is excluded from every public surface (feed, top, for-you, discover, search, non-owner artist pages) and inert (no follower DM, embedding, copyright, or genre hooks).
- **capability + scope**: private is offered only when the PDS supports spaces, and the space scope (`include:<privateMedia>`) is requested **on demand** when a user picks private — never proactively, because a non-supporting PDS resolves the permission set and over-grants a meaningless scope (#1560). the scope-upgrade flow resumes the interrupted upload (#1563).
- **playback**: credential-gated proxy — `/audio/{id}` → `getMemberGrant` → `getSpaceCredential` → ranged `getBlob` (206), owner-only, credential cached across seek requests; non-owner/anon → 404.

**supporting resilience fixes (general, not space-specific — worth keeping regardless of the bet)**:
- PDS-blob upload survives concurrent token rotation (#1565): refresh on every 401 + a **redis distributed refresh lock** (`oauth_refresh:<session_id>`) replacing the in-process `asyncio.Lock` that couldn't coordinate across worker processes. this fixed a *silent* R2-only fallback that had been dropping audio blobs off users' PDSes (mostly post-March-6, when PDS-blob upload became default-on per #1060) — verify with the actual PDS record's `audioBlob`, not the DB flag.
- OAuth PAR retried on transient `ReadTimeout` (#1566); empty OAuth-start errors now surfaced with type + traceback (#1561); owner can open their own private track page (#1567 — the `/track/[id]` SSR load runs anonymously since the session cookie is API-host-scoped, so it now falls back to a client-authed fetch).

**ZDS-side fixes (the user's reference PDS, separate repo)**: permission-set `include:` OAuth resolution; PAR handled-errors (4xx instead of 500); and the refresh-token-lifetime bug — ZDS had been giving refresh tokens the access token's 1h expiry, so every session died ~1h after login until re-auth (broke uploads and private playback).

===== 2026-07.md =====

previously 2026-07-09 (documented the July 2–9 window: **repeat-one** #1653/#1654/#1657 — @AilaScott's #1518 revived with authorship preserved, cut to an off/one toggle, two design iterations on the icon and the queue-sidebar placement; **collection continuity** #1626 + skip-on-load-failure #1627; the **subsonic `/rest` surface** #1644–#1651 built client-by-client (Amperfy, Shelv) with navidrome-native login compat; **storybook + enforced axe a11y gate** #1634–#1642 including the track-row nested-controls fix; **browserless/JIT dev-token minting** #1629–#1631; the **radio embed boundary fix** #1652. known issues: integration suite entry updated — JIT mechanism exists, workflow wiring remains, current failure mode is exit 127). previously 2026-07-02 (archived the whole **June 2026** section to `.status_history/2026-06.md` now that it's a prior month; documented **post-login intent preservation** #1624 — signing in now returns you to wherever you were via the `plyr_return_to` cookie armed at every sign-in touchpoint, with a new listener/creator no-intent landing default, reviving the stale #1448). previously 2026-07-01 (documented the radio arc: **rotation breadth** #1620 — per-station rank decay, 4h reseeding, and a per-station exploration floor took `loved`/`deep-cuts` from 8% to ~55% of the catalog aired over 14 days while keeping 86% of `loved`'s airtime on ever-liked tracks, shipped in release `2026.0701.205443`; **radio play counts + teal scrobbles** #1622 — signed-in radio listening had never fired `POST /tracks/{id}/play` (radio's direct `src` swap bypassed the queue loader that arms play counting), so it never counted plays or scrobbled; fixed frontend-only, verified end-to-end via teal play records on a listener's PDS. also backfilled June 29–30: **copyright flags no longer silently wiped** #1615 (sync now clears only on explicit negation — flagging had been non-functional since #703) and **ingest dead-audioUrl verification** #1616 + its retrospective docs #1619. known issues: added the red-since-June-4 staging integration suite (expired `PLYR_TEST_TOKEN_*` sessions) and the track-1045 307 loop; removed the fixed copyright-wipe entry). previously 2026-06-26 (**status-recap audio now carries its own transcript** #1613 — the status-maintenance action renders a podcast transcript to audio and uploads it as a plyr.fm track, but discarded the transcript; it's now attached as the track's `--description`, carried between the two workflow phases as a `status-audio-<branch>` build artifact instead of being committed to the repo). previously 2026-06-25 (backfilled ~2 weeks of work spanning three tagged prod releases plus two frontend-only releases: **client logos** went transparent with a WCAG-1.4.11 contrast keyline #1608/#1609 (frontend-only, June 25); a **CF Pages lockfile incident** #1606/#1607 had broken every frontend deploy — fixed by committing the text `bun.lock` and deleting both the binary `bun.lockb` and a stale `package-lock.json`; release `2026.0620.184443` brought the **live-infra costs feed** #1599 (~$20→~$68/mo real) and **jetstream identity propagation** #1603/#1604 (handle renames had never propagated — `#identity` events carry no handle, so resolution moved to microcosm slingshot + a dedicated process group); release `2026.0614.214124` brought **ALAC-in-m4a transcode detection** #1598 and **radio/embed autoplay hardening** #1596/#1597; release `2026.0611.221739` brought **local-dev fresh-DB onboarding fixes** #1584/#1585/#1586 (async alembic + `just db-init` + driverless-URL coercion), the **collections/design-system refactor** #1579–#1591 (groundwork for epic #1578), and **embeds always-blur sensitive artwork** #1577. updated known issues (copyright-flag wipe #1602, costs CF $0 gap) and the cost structure to ~$68/mo). previously 2026-06-10 (documented two June 10 events: (1) the **permissioned-data pivot** #1573→#1574 — ZDS removed the protocol-level member list from `com.atproto.space.*` per the upstream thread [removing the member list](https://discourse.atprotocol.community/t/removing-the-member-list/895); the credential is the substrate and reader/group access moves to the app layer. plyr depended on none of the removed surface, so #1574 was a docs/framing-only change reframing our owner-only access as explicit app-layer policy — the unfinished-proposal caveat made real; and (2) the **prod release `2026.0610.034454`** — the whole accumulated stack shipped to prod: the visibility migration backfilled exactly as the dry-run predicted (884/20/4/0 of 908), the auth/upload resilience fixes now protect all users, private media is live-but-inert (no prod PDS has the surface). migration learning: a destructive column-drop via fly `release_command` caused one self-healing cutover error — use expand/contract next time).

**technical notes**:
- **live is preemption, not a rotation entry.** The rotation's position is *derived* —
  `loop_offset = epoch_seconds % loop_duration` — which is what lets every listener
  compute the same "now playing" with no server state, and what makes `/radio/state`
  cacheable. A broadcast has no known duration, so putting one in the loop leaves the
  loop with no period and dissolves that property entirely. Modelling it as preemption
  keeps the loop running as the clock it is: a live show interrupts automation, and
  when it ends automation resumes wherever wall-clock time has got to. That is also
  just how radio works. The practical payoff is that stations, lenses, the sampler and
  #1525's airtime-fairness work are all untouched — `Station` gained one optional
  field.
- **the allowlist is the `STATIONS` tuple.** Who may preempt is a curation decision
  made in code, not something a publisher asserts about itself. Live audio cannot be
  fingerprinted before it airs and the entire moderation pipeline assumes a stored
  file, so opening this to other broadcasters is a separate decision gated on
  moderation rather than one inherited from this change.
- **`live` is additive on the state response.** A client that predates the field plays
  the rotation as before, which on this station means the recorded fallback — a
  coherent degrade rather than a broken one. hls.js is imported only when a live
  station is tuned on a browser without native HLS, so the other four stations and all
  queue playback never download it.
- **a broadcaster's status bit must not be able to take a station off air on its own.**
  relay-eval reported `live: false` for roughly 40 minutes while its playlist kept
  advancing and its segments decoded fine; plyr believed it and showed OFF AIR over
  audio anyone could have played. They fixed the endpoint (`live` now derives from the
  newest segment in the playlist), but the failure mode was worth designing out: a
  *negative* report now gets a second opinion from the playlist itself — no
  `#EXT-X-ENDLIST`, and a `PROGRAM-DATE-TIME` on the newest segment within 45s. A
  positive report is still trusted immediately with no extra fetch.
- **three self-inflicted bugs, every one caught by loading the page and none by the
  API.** The page gated its entire on-air block on a rotation entry existing, so a live
  station with an empty rotation rendered "no tracks in rotation yet" *and* omitted the
  tuner — a dead end, made effectively permanent because the station choice persists in
  localStorage, so bare `/radio` kept restoring it. Separately, covers were being
  cropped to a tall slice (pre-existing on all four stations: `height: 100%` resolved
  against the stage and beat `aspect-ratio`, so a square 1200×1200 cover rendered
  478×846). Fixing that left a dead band under the artwork where the stretched cover
  used to be, because `.art-stage` and `.now-block` were still growing to fill space
  nothing occupied any more.
- **a broadcast carries its own cover.** relay-eval renders one per interval, so
  `artwork_url` is read per-probe rather than baked into station config, and renders
  through the normal cover path. The station also credits its source: `source_url` on
  the station links the description to relay-eval.waow.tech/sonify, modelled as a field
  rather than a link hardcoded to one slug — the corpus-backed stations correctly have
  none.
- **the broadcaster is now CDN-fronted.** At ~108 kbps per listener plus an
  uncacheable playlist, 1000 concurrent listeners meant ~108 Mbps and ~500 req/s
  against a single Hetzner box that also runs the eval collectors, the live-rate meters
  and the encoder — listener load would have degraded the very measurements the audio
  is made of. Segments cache immutably (unique names, content never changes); the
  playlist takes `s-maxage=2`, comfortably under one segment duration, which is the
  line that matters for liveness. Tiered Cache needs a paid *zone* plan — account-level
  Workers/R2/Images subscriptions do not grant it — but it is a rounding error here:
  ordinary edge caching already takes origin load from ~255 req/s to roughly 5, because
  it scales with POP count rather than listener count.

===== 2026-08.md =====

the homepage tag row was one flat scroller, so browsing carried the clear chip and the
selection itself out of view — and a selection restored from a previous session that
wasn't in the fetched top-15 was invisible and undismissable. The active selection is now
pinned left, always visible and individually deselectable, rendered from the selection
itself rather than the fetched list; unselected tags scroll in the space that's left.

**what shipped**:
- an ambient wash derived from the on-air artwork (#1753): accent colors sampled from the
  cover drive a page-level glow, plus a `theme-color` tint for mobile chrome.
  **currently inert in production** — the images hosts send no
  `Access-Control-Allow-Origin`, so the canvas sampling fails closed and the page keeps
  its neutral look until a CORS header is added (held for an infra sign-off).
- long track titles marquee via the existing `ScrollingText` instead of clamping.
- layout repairs the work surfaced (#1754, #1755): the rotation deck no longer pins to the
  viewport bottom with a dead band above it, the station title is two deliberate rows, and
  a short viewport can no longer compress the station column under the deck.
- `/radio` fits its viewport with **no vertical scrolling** (#1756): the artwork is the
  page's one flexible element, sized from the space left after the fixed chrome.

**decisions** (both standing rules now): the CRT treatment shipped in #1753 and was
removed in #1756 — it drew on top of artists' cover art, which is the artist's intentional
presentation, never the platform's to decorate; effects derived *from* the art are fine,
effects *over* it are not. And `/radio` is an appliance, not a document: if space runs
short, content scales — scrolling is not the fallback.

Moved out of STATUS.md during the August 17–23 maintenance run: the private-media
access-list arc (#1876–#1905), the first-click comment-timestamp seek, the iOS
lock-screen scrub unwind, teal's production lexicons, slug transliteration, DPoP-bound
space credentials, the comments panel / track-page redesign, and the download policy.

#### people who can hear your private tracks (#1897–#1905, August 21–22 — prod `2026.0822.185531`)

**why**: nate's direction after the sign-in work: "private" should not have to
mean "only you" forever; an artist should name the people who can hear their
private tracks, by identity, in the portal. staging-first until we're happy —
this touches the permission set every session consents to.

**vocabulary, drilled** (Proposal 0016): the **space authority** is the DID
that decides (the artist); the **space host** is the service that mints
credentials for it (the PDS today); the **repo host** stores the bytes.
"space owner" is not a protocol term — it means the authority. a reader never
holds a working URL: their *app* trades a delegation token from *their own*
PDS for a credential the authority's host mints, DPoP-bound to the app. so
access is by DID, links cannot leak, and **a member must be on a PDS that
implements spaces**.

**the legwork that surfaced**: plyr's permission set granted
`authority: "self"` only, so a member's session could never obtain a
credential for another artist's space whatever the member list said — Bulletin
grants `authority: "*"`. #1898 revises `fm.plyr.privateMediaAccess` in place
with a read-only `authority: "*"` permission (zds passes `*` through at token
issuance; verified in `permission_sets.zig`), reported as
`permissioned_spaces.reader` on `/auth/me`. **open until the revised set is
published to staging** (`NAMESPACE=fm.plyr.stg … publish_permission_set.py
privateMediaAccess`, nate's credential) and sessions re-consent.

**what landed on staging**:
- #1899 — `add/remove/list_space_members` wrappers; `remove` also forgets the
  credential plyr cached for that DID (credentials live 2h by protocol with no
  revocation, so removal is eventual). `scripts/permissioned_smoke.py` gains a
  two-account leg proving a member reads the owner's blob through its own PDS's
  delegation token.
- #1900 — `private_media_members` mirrors the PDS list (source of truth;
  written through on every add/remove, reconciled from `listMembers` when the
  owner reads it, served as fallback when the PDS can't answer). visibility
  guards become async and DB-backed; both private audio paths accept members,
  minting from the requesting session. `GET/POST/DELETE
  /artists/me/private-media/members`. non-members still 404.
- #1901 — the `/portal/manage` section ("private tracks": search a handle,
  add, remove) reusing `HandleSearch`; the e2e gains an optional cross-account
  leg (`ALPHA_TEST_HANDLE/PASSWORD`, meant for `nate.spaces-alpha.bsky.network`
  on the official implementation, with bufo.uk on zds as owner).

**reconciled, not merged**: membership is the artist's explicit choice and
instant; supporter standing is a verifier's answer with a 5-minute cache that
expires. they stay separate facts — never auto-`addMember` from a payment
event; "supporters can hear my private space" would be `managingAppPolicy`
with plyr's `checkUserAccess` answering at mint time. downloads of private
tracks stay refused for everyone (even the owner) until a private download byte
path exists. design: `docs/internal/architecture/private-media-access-list.md`.

#### private media is requested at sign-in; the grant is the capability (#1891, #1893–#1895, August 21 — prod `2026.0821.231527`)

**why**: nate's question — "shouldn't it request that ability on login?" —
and a fact check against the official alpha. #1885 decided "can this PDS
do spaces" from `scopes_supported` in the authserver metadata. The
reference `oauth-provider` never lists dynamic scopes there ("other atproto
scopes can't be enumerated as they are dynamic"), so the Bluesky-hosted
alpha PDS (`spaces-alpha.host.bsky.network`, health
`{"version":"permissioned-data"}`) advertises only `atproto` + `transition:*`
— and #1885 hid private media from every account on it. zds
(`pds.zat.dev`, `pi.chadtmiller.com`) is the one implementation that adds
`space:*`; `pds.cauda.cloud` and `bsky.social` don't.

**what shipped**: Bulletin's pattern. every sign-in requests
`include:<ns>.privateMediaAccess`; a spaces PDS expands it into `space:`
grants at consent (`granted: true`), any other PDS leaves it unexpanded, and
an authserver that rejects it at PAR with `invalid_scope` gets the sign-in
again without it. this is #1559's design; #1560's objection ("scope granted
≠ PDS implements spaces") is answered by expansion (#1881). sessions from
before this still take the one-time upgrade, which now says what it does —
the button reads "approve private media" — and holds the upload (files in
IndexedDB) or recording across the redirect and completes on return without
a second click.

**verification**: loopback-client PAR with the prod include → `201` on the
alpha PDS, bsky.social and pds.cauda.cloud, each `/authorize` rendering a
normal sign-in; zds rejects loopback clients, so its evidence is plyr's real
client doing the same PAR in the e2e. on staging after merge both browser
flows pass with `granted: true` straight from sign-in and no consent step.
nate then signed in on staging with `nate.spaces-alpha.bsky.network` — the
first real session on the official implementation: PAR 201, token, no
scope-upgrade, and a private upload that created the space and wrote the
record on the alpha PDS, then streamed back through the credential proxy.
released to prod as `2026.0821.231527` with #1893 (the owner's private
tracks were missing from their own artist page — SSR is anonymous — and
`/artists/{did}/analytics` counted private tracks for every visitor; both
fixed, the e2e checks the page as owner and as a stranger) and #1895 (the
private option's copy: "only you can play it. nothing public, nothing in
feeds." instead of protocol vocabulary). **still unverified**: token
exchange on a non-spaces official PDS with the include present (#1560 saw
it complete on a standard PDS).

#### private memos from /record never reached consent; browser e2e for private media (#1887–#1889, August 21 — prod frontend)

**what shipped**:
- `frontend/e2e/private-media.mjs` and `frontend/e2e/record-private.mjs`:
  Playwright drives stg.plyr.fm with the zat test account through real OAuth
  (PAR → zds consent → callback), a private upload, the consent round trip,
  and playback from a fresh session; the record flow uses Chromium's fake
  microphone and asserts title + private visibility survive the stash.
  shared plumbing in `e2e/lib.mjs`. runs on every merge to main, on PRs that
  touch `frontend/e2e/**`, and via `workflow_dispatch`; on failure it prints
  the browser's API requests and console errors and uploads screenshots.
- `/record` stashes `$state.snapshot(tags)` and restores the chosen private
  visibility on the way back (it fell back to public before).
- eslint has a node-globals block for `e2e/**/*.mjs` (#1887 merged with
  pre-commit red on this).

**verification**: the record flow failed at `[consent]` against the
pre-fix staging build with the exact `DataCloneError`, then passed on main
after the Pages deploy: `[restored]` → private track → `206` from the space
proxy → cleanup. prod verified by the served `/record` chunk matching the
fixed build.

#### the createSpace body drifted from the spaces-alpha lexicons (#1876–#1878, August 21 — prod `2026.0821.071650`, `.073416`)

**why**: zds aligned with the published spaces-alpha lexicons on August 20
(zds `d68e94d`, atproto `2f77206`) and rejected the pre-alpha
`com.atproto.simplespace.createSpace` body plyr still sent — `did` plus a
`config` wrapper with a string `policy` — with `400 Missing policy`. every
first private upload from a pds.zat.dev account failed at space creation. same
drift class as #1656; reported by the zds side.

**what shipped**:
- `ensure_personal_space` sends the alpha body: `{type, skey: "self", policy:
  {$type: …#memberListPolicy}, appAccess: {$type: …#open}}`, anchored on the
  authenticated DID. zds authorizes the authority on its own member-list space
  without an explicit `addMember`, so owner-only stays zero-config. the unit
  test pins the exact payload and the absence of `did`/`config`.
- `list_space_repos` / `list_space_repo_ops` accept `cursor` (`since` is
  optional): a full page carries `cursor`, the head page carries the signed
  `commit` and no cursor. neither function assumed `commit` before, but neither
  could page.
- the #1856 rollout bridge — retry a `401 AuthenticationRequired` with a Bearer
  credential for the pre-DPoP zds — is deleted (#1878). a 401 on a space read
  now only renews the credential.
- `docs/internal/architecture/permissioned-private-media.md` names the contract:
  the `permissioned-data` branch-tip lexicons, with
  [Bulletin](https://github.com/bluesky-social/bulletin) as the reference
  client.

**verification**: old vs new body sent directly to pds.zat.dev on a fresh skey
(`400` vs `200`, `getSpace` echoes the unions); `scripts/permissioned_smoke.py`
green; the PR's CI ran the live private-media integration — real upload →
proxied playback → delete against zds — with and without the bridge. no user
impact: production has zero private tracks, staging's two belong to the test
account.

**technical notes**: reading Bulletin's whole atproto layer for the comparison
settled where plyr stands. the request/response surface plyr uses — space
creation, the delegation-token → DPoP-bound credential exchange, record writes,
`getBlob` — matches the reference client. the gap is architectural: Bulletin
is a *syncing service* (durable replica, `listRepoOps` to the `commit` then
`verifyCommit` against the writer's DID key and an LtHash state check, `getRepo`
CAR for initial sync, `registerNotify`/`notifyWrite`, and a `managingAppPolicy`
whose `checkUserAccess` callback it serves); plyr is a *proxying client* with no
replica, using `memberListPolicy` with nobody added. that is a product choice
for owner-only media, not drift — but `lib/sync/engine.ts` is the template if
#1684 ever needs a verified replica.

#### space credentials are DPoP-bound (#1856, August 14 — prod `2026.0814.200348`)

permissioned-space credentials now bind to an independent ephemeral DPoP key,
with operation-specific proofs on credential reads including ranged blob
playback, and the credential cache keyed by resident DID and space. a narrow
rollout bridge retries only exact `401 AuthenticationRequired` responses from
the current pre-DPoP ZDS — it never downgrades proof or policy errors.
verified against live ZDS via the private-media integration suite.

**what shipped**:
- keyboard on a focused queue row: arrows move, delete/backspace removes
  (focus stays in the list). the first cut also bound `l` to like — it
  shadowed the global `l` = next-track and nate called it out: a shortcut
  collision is a question, not a silent contextual override. reverted
  (#1915); a like key waits on his pick. both lessons are now `self-review`
  checklist items (#1918), along with "reuse an existing action's copy"
  (#1917: the queue toasted bare "liked" while the menu said "liked <title>").
- toasts wear the app's glass (#1916): the container hardcoded a dark rgba in
  both themes — wrong in light. now the same color-mix surface, glass border
  and shadow as the queue cards. aesthetic only, per nate.
- two real races (#1919), diagnosed from staging spans (11 PUT + 12 GET + a
  409 in one minute): a 409 on `PUT /queue/` adopted server state wholesale,
  discarding the mutation whose toast had just fired (refresh showed it once a
  later push rewrote it); and even a 200's echo snapshot clobbered anything
  done mid-flight. now: a conflict re-pushes local intent once under the new
  revision (a second conflict concedes — another writer is real), and a
  mutation-epoch guard skips stale echoes. plus: the swipe dismiss left a
  height-0 wrapper that the keyed each handed back to a re-added track — an
  invisible row with the count disagreeing (nate's screenshot).
- gesture discrimination (#1920): the swipe used to die at the first pointer
  event where vertical wobble edged past 6px — exactly how a thumb-arc swipe
  opens. now 8px of travel, one decision, swipes winning to ~53° off-axis.
- reorder physics (#1921, #1922): rows are measured once at pickup
  (`reorder-plan.ts`, pure and unit-tested); the lifted row scales under a
  real shadow (escaping its swipe wrapper's clip), neighbours animate out of
  the way iOS-home-screen style, a subtle accent line marks the landing gap,
  haptics tick on pickup and slot change. #1922 unified it: native HTML5 drag
  is deleted, mouse and touch share the engine (mouse: vertical drag anywhere
  on the row; the swipe owns horizontal via the same mirrored 0.75 bias), and
  the landing line moved from viewport space to the scroll container's content
  space — the "line in the wrong spot" was a `scrollTop` bug.

#### private media grows an access list (#1876–#1905, August 21–22 — prod `2026.0821.071650` → `2026.0822.185531`)

Full write-up in `.status_history/2026-08.md`. Four days took private media from
owner-only to an artist-named list of people who can hear it:

- **the contract caught up** (#1876–#1878): zds moved to the published
  spaces-alpha lexicons on August 20 and rejected plyr's pre-alpha
  `createSpace` body with `400 Missing policy`, failing every first private
  upload; `ensure_personal_space` now sends the alpha body, space reads page by
  cursor, and the pre-DPoP Bearer bridge is deleted.
- **the grant is the capability** (#1881, #1885, #1891, #1903): deciding "can
  this PDS do spaces" from advertised `scopes_supported` was wrong — the
  reference `oauth-provider` never lists dynamic scopes, so the official
  alpha PDS looked incapable. Every sign-in now requests
  `include:<ns>.privateMediaAccess`; a spaces PDS expands it into `space:`
  grants at consent, others leave it unexpanded, and a PAR `invalid_scope`
  retries without it. Legacy sessions take a one-time upgrade that holds the
  in-flight upload or recording across the redirect.
- **members** (#1897–#1901, #1905): the `simplespace` member list on the
  artist's PDS is the source of truth. Both private audio paths mint from the
  *requesting* session, so a member streams through their own PDS's delegation
  token; non-members still 404. (This first shipped with a `private_media_members`
  mirror refreshed only when the artist opened their list in plyr — removed the
  next day, see below.) The portal gained a "private tracks" section for adding and removing by
  handle. Refusals now match the `getSpaceCredential` lexicon names instead of
  500ing. Membership and supporter standing stay separate facts by design —
  design doc: `docs/internal/architecture/private-media-access-list.md`.
- **verification**: a real session on `nate.spaces-alpha.bsky.network` (the
  official implementation) created a space, wrote the record, and streamed it
  back through the credential proxy; Playwright drives the private-media and
  `/record` flows against staging on every merge to main (#1887–#1889).

previously 2026-08-27 (**an upload that fails before sending stops blaming the internet**. woody's third field report in a week ran to a client-side cause with server-side evidence: four attempts each left a CORS preflight and no POST in Logfire, and his console's `net::ERR_ACCESS_DENIED` named macOS denying the browser read access to a NAS-hosted .aiff. #1943 gives the 0%-instant failure branch honest copy — `upload failed before sending — try re-selecting the file` — shipped to prod as a frontend-only promote and verified in the live chunk graph. one loose end recorded in known issues: the upload XHR's 300s timeout is shorter than real successful uploads.) previously 2026-08-27 (**two field reports, zero plyr bugs**. a ~300MB wav's multi-minute transfer window read as a failed/unlisted upload — end-state verified fully public, no defect; and one listener's dead player traced to Cloudflare's JAX colo serving 100% 5xx on the R2 media domains while every other colo was healthy and the status page said nothing — recorded as a known issue with the ray ID and the colo-scoped analytics recipe. two backlog items captured from the same conversations: text-forward audio UX and community-contributed audio for text posts.) previously 2026-08-26 (**status maintenance for the August 23–26 window**. Archived the August 21–23 detail to `.status_history/2026-08.md` — the whole queue direct-manipulation arc (#1907–#1924), the metadata edit that deleted a track's audio from its PDS (#1904), and the private-media access-list build-out (#1876–#1905) — taking STATUS.md from 568 lines to ~445, and trimmed this trailer, whose older entries now live in the same archive file. Reordered the remaining August 23 entries so #1930 sits above the queue arc it postdates, and gave it its PR number. Rewrote current focus to lead with the arc that is actually live: supporter standing moving off atprotofans and onto attested.network attestations, with the ATM boundary settled and phase 1 waiting on an allowlist. Retired the downloads arc's 'next' item, since #1939 is exactly the entitlement swap it was waiting for. One new known issue recorded rather than left in a PR body: a broker proof does not pin the payer record it signs, so `subject` is the payer's word. Recorded the podcast recap for August 23–26.) previously 2026-08-26 (**supporter gating learns attested.network payments**. the plyr × ATM arc went from first call to production in two days: position doc #1936 and integration plan #1938 settle the boundary — ATM's checkout owns the payer OAuth and writes the payer record, plyr reads/respects and never holds a payments-write credential — and #1939 ships phase 0, a neutral `validate_supporter` choke point that verifies attested.network payer records against trusted-broker proofs ahead of the atprotofans branch, released as `2026.0826.054059`. live-data spike found broker proofs don't pin payer-record content and that ATM's `payment.lookup` is public — both queued as questions for Joe ahead of the allowlist.) previously 2026-08-24 (**a processing track looks processing before you press play**. #1934 surfaces the interim-rendition state on rows, cards and the track page instead of only toasting on click, after woody's AIFF upload sat unplayable in Chrome for ~4.5 minutes; the delay itself is now two issues (#1932 notification timing, #1933 the 90s R2→disk stream). also opened eurosky-social/eurosky-social-app#199 so mu.social renders plyr album and playlist links as inline players.) previously 2026-08-23 (**status maintenance for the August 17–23 window**. Archived the August 14–22 detail to `.status_history/2026-08.md` — the private-media access-list arc, the first-click comment-timestamp seek, the iOS scrub unwind, the comments panel, and the download policy — taking STATUS.md from 719 lines to ~460, and trimmed this trailer, whose older entries now live in the same archive file. Rewrote current focus around the two arcs that are actually live: the queue as a direct-manipulation surface, and private media now that it has a member list rather than an owner. Corrected the queue entries' dates, which were a day or two ahead of the merges they describe. Two new known issues recorded rather than left in a PR body: the 66 production tracks whose PDS blobs the edit bug deleted, which nobody has decided how to repair, and the re-consent the revised permission set requires of existing sessions. Recorded the podcast recap for August 17–23.) previously 2026-08-21 (**the createSpace body drifted from the spaces-alpha lexicons**. zds moved to the alpha lexicons on August 20 and rejected plyr's pre-alpha `createSpace` body, failing every first private upload on pds.zat.dev; #1877 sends the alpha body and lets `listRepos`/`listRepoOps` page by cursor, #1878 deletes the now-dead pre-DPoP Bearer bridge from #1856. verified old-vs-new body directly against zds, the smoke script, and the live private-media integration in CI; no user impact since prod has zero private tracks. the architecture doc now names the branch-tip lexicons and Bulletin as the contract, and the entry records how plyr's proxying client compares to Bulletin's syncing service.)

**what shipped**: `POST /tracks/uploads` opens an R2 multipart upload on a
staged key in the private bucket; each 10 MiB part is its own `PUT` (3 in
flight, a 60s *stall* timeout measured from the last progress event, 5
attempts with backoff); `finish` validates the same metadata as
`POST /tracks/` via the shared `parse_upload_metadata`, checks the part
list, and enqueues the worker. the worker's new phase 0 settles the staged
bytes — stream once to disk while hashing, scan duration/ALAC, server-side
copy to `audio/<hash>.<ext>` (or `uploadBlob` for private media) — and the
rest of the pipeline runs unchanged. `POST /tracks/` remains for the SDK;
`reap_abandoned_transfers` closes sessions idle 24h. docs:
`docs/internal/backend/resumable-uploads.md`.

#### plyr never stores membership — access is the space credential (#1930, August 23)

Now the authority answers. `backend/_internal/private_access.py` asks the
artist's space host for a credential with the reader's own session and holds
only that answer for as long as the protocol says it is good: a credential for
its lifetime, a refusal for five minutes (the same window a verifier's answer
gets in `atprotofans.py`), an unreachable host for no time at all. Nothing is
refreshed by anything the artist does in plyr; add/remove through plyr only
drop what plyr holds for that pair so the next request asks at once. Listings
show the private tracks of artists the viewer currently holds a credential
for and never fan out into mints; an artist's page asks for that one artist
first. A refusal at read time is now the same 404 as a missing file. The
table, model, mirror code and reconcile are gone (migration `a81c2d9e4f07`);
`GET /me/private-media/members` reads the PDS every time and says so (502,
with a retry in the portal) when the PDS cannot answer, instead of showing a
copy. Design: `docs/internal/architecture/private-media-access-list.md` §3.
Sources: Daniel Holmgren's "Boring Auth" diary and Nick Gerakines' "Space
Access" (both via pub-search), `notes/protocols/atproto/spaces.md`.

===== 2026-09.md =====

**why**: #1962's docked bubble sat at the player's edge, which on phones is
exactly where the share/download/comments row is — nate: "thoughtlessly
placed. unaware of what else is on the page, it weirdly blocks the stuff
that's there even tho we have so much space." and a burst of comments
replaced the single bubble each time, so ten comments in three seconds
showed one.

Radio, track, album, playlist and artist embeds now use consistent typography,
neutral surfaces, intact artwork and prominent transport controls. The review
started with their last edits (August 23's lint sweep), the January–March
track/collection layouts and May–June radio layout, then followed the later
player history: readable metadata, generous seek targets and unobscured covers.
Track and collection seeking now uses a keyboard-accessible native range input.
Collection lists scroll within the space above the transport; the iframe layout
owns its viewport height so long lists cannot push controls out of view.
Existing station/autoplay URLs, media-session behavior and moderation remain.

#### Space checks follow the track's listening audience (#2057, September 14 UTC)

**why**: ordinary signed-in playback asked for Space credentials even when the
artist's PDS did not support Spaces. Those requests returned 400s, added latency,
and logged warnings before playback succeeded.

**what shipped**: streaming, HEAD preflight and offline URL resolution ask the
Space authority only for tracks set to “my Space members,” after releasing the
database session. Public listening and the signed-in, owner and supporter gates
keep their existing behavior. This follows the work's policy, not whether its
artist has a Spaces-enabled PDS or its audio lives in private R2 storage.

**verified**: production release `2026.0914.040530` contains this fix. All 54
staging API checks passed, including actual protected-Space blob reads and
non-member denial; browser playback, sign-in CTA and the standard private-track
404 passed. Production playback/download bytes, discovery exclusions and access
gates passed. All nine authenticated production smoke traces had zero
unnecessary Space-authority calls. The backend suite passed 1,752 tests with
25 existing skips in 21.42 seconds. The separate browser-upload sign-in failure
remains documented under known issues.

The publishing round trip exposed a missing transition: removing restrictions
left the track in private R2 with no PDS blob. Public-policy preparation now
streams the playback audio back to the PDS, publishes CDN copies of playback
and original audio, and rewrites the record before committing the new policy.
The PDS-upload opt-out remains effective; native Space boundaries remain separate.
Private copies are retained because tracks and revisions can share their keys.
The stored-audio upload operation is shared with Portal saves, per-track PDS
migration and revision restoration, preserving AudioKey resolution and streaming.

Portal defaults now supply listening, downloads, discovery and optional rights
settings to uploads. Tracks save a concrete policy; album application preserves
explicit track exceptions unless the artist elects to replace them. Restricting
an existing work prepares protected audio before updating its published source.
Previously public copies cannot be recalled. Native Space boundaries remain
explicit and are not rewritten by this operation.

**what shipped**:
- `_create_records` takes an artist-scoped advisory lock and re-runs the
  duplicate query in the transaction that inserts the pending row; `/upload`
  ignores submits while one is in flight (#2063). The duplicate query no
  longer raises `MultipleResultsFound` for an artist who already has twins.
- `e2e private media` had been red on every push since #2049 (September 12,
  ten runs): `getByLabel('who can listen?', { exact: true })` cannot match a
  label that wraps its `<select>` (#2064). It then raced the deploys, so
  `frontend/e2e/wait-for-staging.mjs` blocks until the head of main is served:
  the `Cloudflare Pages: plyr-fm-stg` check run names the build's unique URL,
  every `_app/immutable` asset it references must return 200 from
  `stg.plyr.fm`, staging backend deploys must drain, and all of it must hold
  for six consecutive samples (#2065, #2067). One `version.json` match was not
  enough: the html flips before the assets do.
- the integration suite then surfaced two real races in one property — the
  Jetstream echo of plyr's own PDS write beating the task that made it:
  unliking shortly after liking resurrected the like for about half a second
  (#2066 covered one ordering, the next run found another; #2069 makes every
  ordering converge: ingest re-checks the tombstone after its insert, and the
  cancel path removes any row re-inserted under the URI); and when the echo
  finalized a pending upload first, the mp3 optimization was never scheduled,
  so ogg/aiff/wav stayed on the interim rendition (#2070). Neither database
  had a stuck track. The suite's token mint gets three retries after one
  upstream timeout failed the September 15 run before any test ran (#2068).

**the shape**: `utilities/publishing.py` — `PublishingPolicy` is three
independent axes, *listening* (public / signed-in / supporters / owner /
space), *downloads* (open / ask / supporters / off) and *visibility* (public /
unlisted / private), with `attach_rights` a fourth choice that no longer
touches storage. protected audio is derived: anything but public listening
with open-or-ask downloads lives in private R2. defaults flow by **snapshot**:
`resolve_publishing(portal, album, track)` picks track override, then album
template, then Portal defaults, and the upload persists the policy plus a
`policy_origin`. album application is an explicit batch that keeps per-track
exceptions unless the artist ticks "replace". migration `311b4f106c90`
snapshots each track's effective policy in SQL, tags gated rows
`r2_private`, drops the old preference column, and has no downgrade; it moves
no bytes. 1,064 prod tracks, four supporter-gated, three native-private. the
SDK/CLI shipped as `0.0.1a25`; legacy upload fields are rejected outright.

**#2057**: `stream_audio` and `get_audio_url` asked `can_access` for every
signed-in non-owner, inside the open DB session; a PDS without Spaces answers
400, which `private_access.py` deliberately does not cache, so every play
re-asked. a ten-line diff moves the call under the space-audience branch after
the session closes. 18-case parametrized test; 54 staging API checks and nine
production traces with zero authority calls; suite 1,752 passed.

**what shipped**:
- `_create_records` takes an artist-scoped advisory lock and re-runs the
  duplicate query in the transaction that inserts the pending row; `/upload`
  ignores submits while one is in flight (#2063).
- `e2e private media` had been red on every push since #2049 (September 12,
  ten runs): a `getByLabel(…, { exact: true })` that cannot match a label
  wrapping its `<select>` (#2064), then a race with the deploys —
  `wait-for-staging.mjs` now blocks until the head of main's build is served,
  every `_app/immutable` asset it references returns 200, backend deploys
  have drained, and all of it holds for six consecutive samples (#2065,
  #2067). The html flips before the assets do.
- the integration suite surfaced two real races of one shape — the Jetstream
  echo of plyr's own PDS write beating the task that made it: unlike shortly
  after like resurrected the like for half a second (#2066 covered one
  ordering, #2069 makes every ordering converge by having both observers
  clean up); and when the echo finalized a pending upload first, mp3
  optimization was never scheduled, so ogg/aiff/wav stayed on the interim
  rendition (#2070). `published_by_us` now gates only run-once side effects.
  The suite's token mint retries three times (#2068).

See `.status_history/2026-09.md` for the full write-ups:
- **publishing permissions are independent of storage** (#2047, #2049,
  #2052–#2058, September 12–14 — prod `2026.0913.023332` → `2026.0914.040530`,
  announced September 13): `PublishingPolicy` is three axes — listening,
  downloads, visibility — plus rights that no longer touch storage; defaults
  flow by snapshot from Portal → album → track; migration `311b4f106c90`
  snapshots 1,064 prod tracks and moves no bytes. #2056 streams private audio
  back to the PDS when restrictions lift; #2057 stops asking a Space for
  authority on every play of a non-Space track. "downloads off" is
  distribution control, not DRM.
- **three musicians who must listen before they publish** (#2031–#2051,
  September 6–12 — prod `2026.0907.200622` → `2026.0913.023332`): Moss, Kite
  and Reed compose every six hours in a sandboxed container; no upload without
  a native-audio self-review, a revision and a peer review of the exact
  rendered hash. No track has passed the full gate. Blind controls say the
  listener hears isolated events and wobbles on a mix.
- **agents on both sides of the API** (#2022–#2025, #2036, September 5–8):
  skills in `.agents/`, `plyr.fm/llms.txt` as the canonical guide with a
  contract check in pre-commit, and the robot glyph shown only for a
  self-applied `bot` label.
- **smaller things** (September 5–13): in-place track editing (#2030, #2045);
  suggested tags for PDS-hosted audio (#2034, #2035); interrupted PDS uploads
  close their streams (#2043); embeds caught up with the player (#2044); top
  tracks default to the past month (#2048).

===== 2026-10.md =====

#### Spaces consent and readiness (October 29)

Permission labels now describe library management and protected audio consistently;
staging and production authority records were published with unchanged grants.
Readiness now requires the complete owner-management grant for each Space, and
scope-upgrade completion verifies both private and playback Spaces. Shared-reader
readiness remains independent. Partial-grant endpoint and callback regressions
cover the previously false-positive states. See the
[permission audit](docs/internal/research/2026-10-29-permission-consent-audit.md).

A production access change correctly blocked audio but left public metadata and
feed eligibility intact. Owner-only listening now restricts metadata to its owner,
independently of the stored discovery setting. Shared filters cover listings,
search, albums, interactions and Subsonic; activity SQL and queue/jam hydration
also enforce visibility. Cached queue and radio metadata are rechecked before
returning it. New owner-only uploads skip public post-create hooks. Denial copy
for owner-only/Space works is generic and offers no misleading sign-in action.
Public PDS records already published are not retracted or migrated by this fix.
See [the audit](docs/internal/backend/owner-only-visibility.md).

[#2233](https://github.com/zzstoatzz/plyr.fm/pull/2233) deployed `02ed1cd5` to staging.
Protected uploads on a Spaces-capable PDS now establish the artist-owned source
before the optional private R2 mirror. Public listening uses an app-restricted,
public-read playback Space; listeners need neither a Spaces PDS nor an owner
credential. Unsupported uploaders must explicitly accept plyr-only storage.
Existing catalogs are not migrated. Promoted to production in
[release 2026.1029.040850](https://github.com/zzstoatzz/plyr.fm/releases/tag/2026.1029.040850)
on October 29 (UTC), including the terminal OAuth session fix (#2239/#2240).
Production OAuth/browser smoke passed at desktop/light and mobile/dark sizes,
including PDS ownership, anonymous playback, download denial and byte-exact owner
recovery. Explicit non-Spaces storage consent and fixture cleanup also passed.
The account-wide cleanup gap in [#2235](https://github.com/zzstoatzz/plyr.fm/issues/2235)
is fixed by [#2238](https://github.com/zzstoatzz/plyr.fm/pull/2238), deployed to
staging as `141a178c`, with 2,094 backend tests passing. The user's PDS deletion
choice and shared/active media remain protected. The final staging suite passed
all 22 ordinary cases; the unchanged 1.5 GiB capacity case also passed. Ten
additional live checks passed on the account-cleanup build.

- **the radio embed airs the firehose broadcast** (#2136, October 9 — promote
  04:25Z): `/embed/radio?station=firehose` never read `state.live`, so during
  a waow.tech broadcast it played the archive or said "no tracks in rotation
  yet". It now asks `/radio/state` with the app's firehose-only rule, warms
  hls.js for a live HLS stream, and falls back when the broadcast ends.
- **switching stations no longer dies after a while** (#2111, nate, October 8
  — promote 23:30Z): autoplay state persists across a station change. Written
  as "hopefully this fixes that"; no report since.
- **the track embed fills near-square and tall frames** (#2137, October 9 —
  promote 06:40Z): frames up to 6:5 stack, the radio embed's threshold; tall
  row frames grow the artwork past 200px. Prompted by the embed on zzstoatzz.io.
- **the track embed falls back when artwork 404s** (#2138, October 9 — on
  staging): track 1227's `image_url` is a dead R2 object while its thumbnail,
  album art and avatar load; the embed walks that list on `onerror`.
- **top tracks stay on the page when the past month is empty** (#2132,
  October 9 — promote 06:40Z): #2108 had dropped the empty fallback, so a
  quiet month hid the section and its toggle. The same PR deleted the
  `.agents` rule telling agents to keep PRs local, which had them stalling.
- **an in-browser equalizer, as an experimental setting** (#2134, October 9 —
  merged; staging only in the report because its backend half is unreleased,
  see known issues): a 10-band Web Audio chain under settings → experimental,
  off by default, per browser, disabled on iOS because WebKit stops a
  web-audio-routed element at screen lock. Routing is lazy —
  `createMediaElementSource` cannot be undone and silences a source that is
  not CORS-readable — so nothing changes until it is switched on; then public
  audio loads `crossorigin=anonymous` and gated audio asks the backend to
  proxy bytes (`?cors=1`) instead of redirecting. A CDN object cached before
  the R2 CORS policy would make the player skip the track; unchecked on prod.
- **desktop track-list artwork went to 80px and back** (#2129, #2130, October
  3–4 — net nothing); **agent instructions live in `AGENTS.md` only** (#2135);
  **the private-sharing browser test is required and runs against prod**
  (#2125–#2127, October 2) — the second-account leg had been skipping without
  its secrets, which hid a ZDS scope failure.

#### private media broke against current hosts, and tracks from other clients were never processed (#2121, #2122, October 2 — prod `2026.1002.021006`)

zds follows the tip of atproto's permissioned-data branch, which changed twice
between September 28 and October 1: `createSpace` and `listSpaces` take
`spaceType` where they took `type`, and a space credential is bound to its key
by an HTTP message signature (`atproto-space`) instead of DPoP. Private uploads
answered `400 Missing spaceType` and playback `401 BadSpaceSignature`. Both are
ported from the upstream verifier and Bulletin's client; there is no fallback
to DPoP. The live test against zds and the browser e2e run pass. The alpha PDS
and a second member's read were not exercised.

the same day, adding a listener still called the removed `simplespace.addMember`
and got `404 UnknownMethod` from zds; #2124 (prod `2026.1002.054138`) uses
`putMember` with a read-only grant and accepts the empty body the alpha PDS
returns. Verified by real requests against both hosts, in both roles. HappyView's
2.16 notes, published October 2, list the same breaking changes from a host's side.

the October 29 spaces alpha removed `com.atproto.simplespace.*`, and zds 0.7.0
(live 2026-10-29) dropped those routes: private spaces are now created with
`com.atproto.space.createSpace` and a `com.atproto.memberspace.policy`, and the
access list uses `com.atproto.memberspace.{putMember,removeMember,listMembers}`.
A refused listener now gets `SpaceNotFound` (400) from the authority, which plyr
already treats as a refusal.

- **the equalizer's frontend is in production, its backend is not** (#2134, October 9): the promote at 06:40Z carried commit `80614c45`, which contains the equalizer; no backend release has followed `2026.1002.054138`, so prod's `/audio/{id}` does not know `?cors=1` and answers a gated track's proxy request with a redirect a credentialed CORS request cannot follow. With the setting on, a gated or private track skips. The setting is off by default; a backend release closes it. Not checked in a browser against prod.

- **browser private-media e2e stops at PDS sign-in** (September 13): runs
  [34767184692](https://github.com/zzstoatzz/plyr.fm/actions/runs/34767184692) and
  [34785740209](https://github.com/zzstoatzz/plyr.fm/actions/runs/34785740209)
  both timed out before upload or playback because the browser blocked the
  `pds.zat.dev` authorization form under `form-action 'self'`. This predates
  #2057. Authenticated API and actual Space blob smoke passed; they do not prove
  that browser sign-in/upload works. The CSP cause remains unresolved.

- **the cross-account member leg of the private-media e2e still skips**: `ALPHA_TEST_HANDLE`/`ALPHA_TEST_PASSWORD` are not set, so the flow that adds a second account to a Space and plays the track never runs in CI.


===== 2026-11.md =====

#2525 adds explicit owner deletion for private tracks, including uncertain-response
recovery and removal from private playback. Eight deployed browser cases and an
iOS simulator deletion/recovery check pass. Confirmation covers the current
record, including concurrent changes; conflict-safe private metadata editing still
requires conditional writes absent from the current Spaces API.

#2512 verifies current Spaces response signatures and canonical record/commit
bindings in the legacy backend and Next client. Next web, staging and deployed
private-media E2E passed at `0580d72c`; native Hermes verified the SDK crypto path.
This restores protocol compatibility, not real-account Next OAuth acceptance.

#2511 and #2514 restore current Spaces credential and membership requests.
Next/staging deployments and the real private-media browser flow passed:
grant, member playback, removal, fresh-session playback and private recording.
The failure was a removed PDS RPC alias; production was not promoted.

#2459–#2484 are deployed to Next. The web client carries production's look and
lowercase voice, compact Home shelves, a single-row tag filter, a dock that
morphs into Now Playing under the finger, solid transport controls, Media
Session, toasts and an animated like. A personal queue and an account's
settings are now kept in Postgres behind one service-auth permission requested
at every sign-in, with Redis as a 24 hour live cache; neither depends on PDS
Spaces. Verified with local identities, a stubbed PDS and Chrome at phone
size; a real signed-in account and the native apps have not exercised it
(#2485). Production was not promoted.

The Spaces-backed Zig/Redis Jam MVP is live on Next. Two independent browsers
passed real OAuth create/invite/join, held duplicate Pause, host scrubbing,
guest seek restrictions, coordinator SIGKILL/re-admission, and decoded radio
handoff without pausing the remaining participant. Both coordinators were
restored and are healthy. No normal production promotion ran.

#### Spaces and real-time playback research (November 5)

The [research/proposal](docs/research/2026-11-05-spaces-realtime-playback.md)
compares the current Spaces proposal and handlers, prior Jam behavior, and pinned
Zig WebSocket/Redis/Docket capabilities. It proposes state and command boundaries
and a measured implementation sequence; no runtime architecture was changed.

Next now runs a Zig appview with independently verified PDS projections and an
Expo / React Native client with client-owned OAuth and direct PDS writes.
Spaces-backed preferences, basic creator-owned Jam rooms, catalog/playback,
Radio and embeds are implemented foundations. Production parity and cutover
remain substantial work.

Moved here verbatim on November 30. These paragraphs describe legacy prod's
standing arcs (sister-radio, the upload pipeline, publishing permissions,
client-side writes, private media). Legacy prod is being retired at the next
cutover; the private-media arc continues on next and is summarized in
STATUS.md's current focus.

**publishing permissions are independent of storage** (#2049, #2056, #2057):
Portal defaults, album application and per-track exceptions are in production.
Listening audience, downloads, discovery and rights metadata are separate choices.
Today “my Space members” also means private metadata; private R2 audio alone does
not hide a work, and since October 29 owner-only listening hides metadata too
(#2244). The playback Space (prod `2026.1029.040850`) preserves audience choices
without making a protected public work members-only. Moving existing works across
Space boundaries remains a separate migration decision.

**private media on permissioned spaces — in production since October 29, still
alpha-tracking** (#1557→#1574, #1684, #1876–#1905, #2233–#2249, epic #1384):
member-private metadata/audio lives in the artist-owned `self` Space, created
since #2248 with the October 29 `com.atproto.space` / `memberspace` methods; its
authority decides membership for each reader; supporter standing is independent.
Protected public audio lives in the separate public-read, app-restricted
`playback` Space (prod `2026.1029.040850`). Host support
(`describeServer.spacesAlpha`) and approved OAuth permissions are separate facts;
readiness requires the complete owner-management grant (#2247). Authority and
repo hosts resolve through `#atproto_pds`. Credential caches and issued mirror
URLs bound revocation without promising immediate recall. See [private media](docs/internal/architecture/permissioned-private-media.md)
and [protected public audio](docs/internal/architecture/protected-pds-audio.md).
Existing-catalog migration is a separate decision; the spec is still moving
(Bryan Newbold, October 11: network rollout expected by end of November).

**next**: remove the `/admin/*` machine-endpoint aliases now that prod calls `/internal/*` (#1691); re-enable `test_private_media.py` somewhere that has the local postgres/redis fixtures (it is excluded from the staging-facing workflow). which surfaces beyond albums/playlists count as queueable contexts (artist catalogs #1353, feeds/search). publish the five record lexicons (`fm.plyr.track`, `.like`, `.comment`, `.list`, `.actor.profile`) with a docs-quality pass on each (next phase after #1569); a production smoke-test harness for private media (file-types × visibilities, fully inert — no DM/listing/stats — per prod release); enable the `copyright-paradigm` flag for own DID and start dogfooding on prod; co-writer / publisher editing UI for `additionalInterestedParties` (backend plumbed end-to-end, frontend deferred); prefill ISWC/ISRC/masterOwner on the portal edit form (we only have the URIs locally, not field contents); fly worker tcp health check (running-but-stuck symptom detector); upstream `atproto_oauth.OAuthClient` body-factory support (lets us drop `_signed_streaming_post`); deploy-docs sanity check; `config.py` decomposition.

- **an owner-only work's public PDS record still names it** (#2245, October 29): #2244 hides title, policy and feed eligibility inside plyr, but the `fm.plyr.track` record for the reported track stays public on the PDS. Retracting or privately republishing it is an explicit decision, not made yet.
- **six `/rest` defects noticed while writing the Subsonic guide** (#2222, October 26, not fixed): `getArtist` loads the first 500 albums catalog-wide and then filters; `getOpenSubsonicExtensions` requires auth; `serverVersion` is `0.0.0`; album/playlist `duration` is 0; `scrobble` skips the adult/copyright filter; `getPlaylist` leaks raw exception text.
- **the moderation stream fixes are still open PRs** (#2152–#2155, October 16): replaying labels from ordered durable events, accepting standard CBOR label notifications, and keeping historical retractions from resolving current flags were prepared alongside #2149–#2151 and not merged. Also open: resuming stalled R2 reads (#2199) and signed-out hidden tags on latest (#2230).
- **optimizing a non-web-playable upload still takes ~5 minutes** (#1933): ~88 s of it is streaming the source out of R2 before ffmpeg starts. #2221 made the DM wait for it; the copy itself is unchanged.
- **AddLine’s upload pause is lifted in source** (November 15): the Python backend now has an empty pause list; Next is unchanged. Production takes effect on the backend release; previously ignored firehose events and failed jobs are not replayed.
- **native radio has not been checked on a physical iPhone** (#2101, #2104, #2105, September 28): the mute fix targets a Safari behavior (`volume = 0` ignored) verified only with a stubbed element; a reported iPhone loop at a track boundary was not reproduced on desktop; HLS Firehose and the lock-screen presentation are unverified on a device. The same gap as the live-radio item below, now for the whole page. Station switching that "plays for a while and then dies" got a fix on October 8 (#2111) written as a hope; whether it held is unreported.
- **sister-radio syndication is one Fly machine with no redundancy** (#2103 → #2102): the `plyr-radio` adapter advertises four stations from a 512 MB machine in Chicago; if it is down, native `/radio` keeps playing but Ana's directory drops the stations after health checks. Consolidation into the backend is the fix.
- **post-create hooks may run twice when the Jetstream echo and the upload task both finalize a track** (staging track 9392, September 18, unreproduced): `ingest_track_create` finalizes a pending row with a plain ORM write, not a compare-and-set, and the upload task's own `post-create hooks completed` landed 14 s after `ingest: finalized pending track` for the same row. The hooks send the notification DM and start the copyright scan. Written up in #2070.
- **a track that publishes while its worker stalls keeps a `failed` job** (#2075, intentional for now): the user is told "timed out — please re-upload" and the re-upload is rejected as a duplicate. Teaching the reaper to recognize the committed track row and complete the job is deferred.
- **PDS blob upload to blacksky.app is unverified after the nonce fix** (#2072): the September 9 failure there had the same `ReadError('')` signature as selfhosted.social, which the fix cleared in prod, but there is no test account on blacksky. #2089 (September 22) fixed a separate Blacksky problem — sign-in dying on its `repo:?` scope serialization — and does not settle this one.
- **the Blacksky sign-in shim is still needed; nothing was filed upstream** (#2089, re-checked October 10): `oauth_compat.py` rewrites `repo:?collection=…` to `repo?collection=…` in the granted scope, for the exact issuer `https://blacksky.app` and nowhere else, before the normal scope check. Blacksky's PDS (rsky) still writes the stray colon at commit `7964ffa` (October 9): its repo prefix constant is `repo:`, `to_repo_scope` appends `?` to it, and its own test asserts the result starts with `repo:?`. Bluesky's reference parser (`@atproto/oauth-scopes`, October 9) rejects a positional part alongside a named `collection`, and the Python client follows it, so without the shim every Blacksky sign-in ends in `Scope mismatch`. It loosens no permission. Remove it when rsky emits `repo?`; the decision on October 10 was not to open an upstream issue.
- **the upload-stall alert shows three job IDs plus "(+N more)"** (#2087): the triage runbook's step 5 says to use the full IDs from the alert; the rest are in Logfire. The freshness monitor's wiring lives outside this repo.
- **nothing alerts when a workflow on main is red**: `e2e private media` failed on ten consecutive pushes (September 12–18) before anyone looked. `gh run list --workflow "e2e private media"` is the check until there is one.
- **light777.selfhosted.social's duplicate track (1323/1324) is theirs to remove**: same `file_id`, one R2 object; the refcount guard keeps the audio when either row is deleted. `test_refcount_prevents_r2_deletion` covers it.
- **staging has two artist rows for `nate.selfhosted.social`**: `GET /artists/by-handle/…` and `GET /albums/…` 500 with `MultipleResultsFound` on staging; prod has one row.
- **one artwork scan returned 400** (September 13, 18:33 UTC): track 1303's
  artwork saved and its CDN read returned 200, but the background request to
  the moderation service's `/scan-image` failed. The trace did not record the
  rejection reason. Neither successful artwork storage nor a completed task
  establishes that this image was scanned; diagnosis remains open.

- **Cloudflare's JAX colo serves 100% 5xx for the R2 media domains** (observed August 27, ~17:00Z onward): users routed to Jacksonville get 500/502 on `audio.plyr.fm`/`images.plyr.fm` while every other colo is healthy — player shows `NaN:NaN`, artwork missing, page otherwise fine. Nothing to fix on our side; unacknowledged on cloudflarestatus.com. If it persists, escalate to Cloudflare support with a ray ID from an affected user (`a31cbef0bed07221-JAX`), the zone, and the colo-scoped analytics. Remove this entry once the 5xx count at JAX drains.
- **a broker proof does not pin the payer record it signs** (#1939, observed August 26): across 7 sampled live attestations, the proof's inner `cid` matches no recomputable CID of the payer record's current content, with or without `signatures`. So verification pins the *proof* and trusts the broker's `verified` status, while mutable payer fields — including `subject`, the artist being supported — are taken on the payer's word. Forging supporter standing for an arbitrary artist still costs one real broker-verified payment to someone, which is why this shipped rather than blocked. Queued as a question for ATM; if the answer is "proofs aren't meant to pin content", the public `network.attested.payment.lookup` endpoint is the better branch anyway.
- **66 production tracks lost their PDS blob to the edit bug** (#1904 fixed the bug, August 22): every metadata edit rebuilt the PDS record without `audioBlob`, so the PDS garbage-collected the blob and jetstream mirrored the blob-less record back. 21 artists affected since March 18; the audio still exists in R2. Repairing means re-uploading and rewriting records on other people's behalf, so it is **deliberately not done** — it waits on nate's call about consent (heads-up post or opt-in). affected rows: `audio_storage='r2' AND pds_blob_size IS NOT NULL AND pds_blob_cid IS NULL`.
- **a DM that fails for a transient reason is never retried** (September 1): `_send_track_notification` correctly leaves `notification_sent` false when the send fails, but the only caller that would retry it is the Jetstream identity-update hook, which does not fire for an ordinary upload. track 1264's chat timeout on September 1 is a permanent miss; #1953 fixed the revoked-session case only. a scheduled sweep of un-notified tracks older than a few minutes is the missing piece.
- **the revised private-media permission set is a re-consent event** (#1898): the `authority: "*"` reader permission only takes effect for sessions that consented after it was published, so a member added before their next sign-in cannot mint a credential yet. Credentials also live two hours by protocol with no revocation, so removal from a member list is eventual.
- **Logfire retention is shorter than time-to-report** ([#1813](https://github.com/zzstoatzz/plyr.fm/issues/1813)): on August 9 the project's earliest record was the same morning. A July 6 PDS-blob failure was therefore undiagnosable a month later — the DB row recorded *that* it failed, never why. Both the new mirroring alert and #1811's failure reasons are only worth as much as the window they survive in. Cheap mitigation for anything we may be asked about later: persist the reason next to the row, which outlives any retention setting.
- **the PDS picker offers tracks this deployment can't read** ([#1814](https://github.com/zzstoatzz/plyr.fm/issues/1814)): `pds_savable_count` checks ungated + no blob + not optimizing, none of which establishes that the bytes are reachable from here. After #1811 the failure is at least legible instead of a bare count, but the honest behavior is not to offer them. Both candidate fixes have an objection — a per-track HEAD is request-time I/O for a metadata endpoint, and an `r2_url`-origin heuristic reintroduces origin-sniffing right after #1805 removed it from the write path — so it wants a deliberate call. A third framing: if the record carries an `audioBlob`, mirror it in (#1778) rather than hide the track.
- **`just backend test` runs serially, CI runs `-n auto`** ([#1815](https://github.com/zzstoatzz/plyr.fm/issues/1815)): the two take different paths through `conftest.py` — serial uses `_setup_database_direct` with no template database, no advisory lock, and no per-worker redis db. The entire parallel bootstrap only ever executed in CI, which is why #1809's bugs were invisible locally despite failing 5/5 once run CI's way. Distinct from the shared-compose-project issue below, which is about *concurrent* sessions rather than parallel workers.
- **pre-#1811 deletes orphaned R2 objects** ([#1367](https://github.com/zzstoatzz/plyr.fm/issues/1367)): track delete and account deletion keyed off `file_id`, so for firehose-ingested rows the delete was a silent no-op and the real object stayed in the bucket with nothing referencing it. Fixed going forward; anything already orphaned is still there. Production has only 5 ingested rows today so the historical blast radius is small, and the sweep that would confirm it is the audit #1367 already asks for.
- **a blind jetstream host permanently discards our events** ([#1796](https://github.com/zzstoatzz/plyr.fm/issues/1796)): rotation's fixed 10s cursor rewind cannot cover a blind window in which bsky traffic kept advancing the cursor (verified in production August 8 — see recent work). Silent loss for third-party-client writes, which the write-echo alert cannot see. Narrowed by #2006 (September 3): a rotation triggered by plyr's own unechoed write rewinds the cursor to before that write, so plyr's own records are replayed; foreign-client writes have no stamp, so a blind host still loses them and nothing rotates for them.
- **parallel agent sessions share one test database** (found August 9): `backend/tests/docker-compose.yml` has no `name:` field, so compose derives the project name from the directory — every checkout/worktree of this repo maps to the same `tests-test-db-1`/`tests-test-redis-1` containers, and two sessions running tests concurrently silently recreate each other's schemas (see the #1801 technical notes for the evening this cost). A `name:` derived from the checkout path, or `COMPOSE_PROJECT_NAME`, would isolate them.
- **an unmirrored `did:web` track is still scanned from a mutable source** ([#1778](https://github.com/zzstoatzz/plyr.fm/issues/1778), narrowed by #1790): the SSRF half is closed — `is_safe_url` now validates the endpoint where a miniDoc enters the system and at both `pds_blob_url` construction sites, and vendors are no longer pointed at the uploader-controlled URL. What remains is the scan-integrity half: a `did:web` track's bytes are served by the user's own host on every request, so a clean copyright scan does not pin what listeners later hear. Pinning the scan to `pds_blob_cid` means fetching and hashing blobs on the track-creation hook — the path #1519 deliberately made non-blocking — so it is a real change, not a validation tweak.
- **the transcoder's auth fails open** ([#1780](https://github.com/zzstoatzz/plyr.fm/issues/1780)): with `TRANSCODER_AUTH_TOKEN` unset it logs a warning and accepts every request, and the app has a public IP. Currently latent — the secret is set and the app is suspended — but `services/moderation/src/auth.rs` returns `SERVICE_UNAVAILABLE` in the same situation, so the transcoder is the outlier and this is a consistency fix.
- **CORS permits every HTTPS origin with credentials** (from #208, closed Feb 2026): `allow_origin_regex` resolves to `^(https://.+|http://localhost:\d+|null)$` with `allow_credentials=True`. Harmless today only because the session cookie is same-site and `SameSite=Lax` is carrying the entire defense — it would become a full CSRF-and-read hole the moment anyone sets `samesite="none"` for an embed, or moves the API off the `plyr.fm` registrable domain. #208's closing summary claimed "CORS validation" and its own item 1 (magic-byte MIME validation) never shipped; uploads still trust the client's `Content-Type`. Worth treating as a lesson about closing security issues against a summary rather than the running system.
- **staging's error-level `SELECT neondb` spans are benign and staying** (August 8; full diagnosis in `.status_history/2026-08.md`): staging's Neon compute suspends after 5 minutes idle while `pool_recycle` is 1800s, so the next checkout gets a dead connection and the OTel instrumentation stamps an `ERROR` span with no message. `pool_pre_ping` recovers transparently — all 95 traces had a succeeding root span. `DATABASE_POOL_RECYCLE=240` was tried and unset again: forcing a reconnect every 240s starved concurrent uploads behind the 3-per-artist gate and timed out three album integration tests. The correct fix, if it ever matters, is disabling scale-to-zero on the staging compute.
- **the `firehose` station has no recorded fallback** (#1741): waow.tech's sonification segments are `unlisted` and the radio corpus is public-only, so when the broadcast stops the station has nothing to play. It now says "off air" and keeps the tuner reachable (#1744) instead of stranding anyone, but publishing some segments publicly is the only thing that gives it real fallback material — a content decision, not a code one.
- **a failed radio play retries forever** (#1750): while the mobile tune-in was broken, the console logged `playback failed: AbortError` on a loop rather than once — something retries a failed radio `play()` indefinitely. Harmless now that playback works, which is exactly why it is worth writing down: it turned a single failure into continuous noise and would do so again for any future playback fault.
- **live radio is verified under WebKit emulation, not on a phone** (#1750): Playwright's WebKit with iPhone emulation reports `ManagedMediaSource`, so the iOS code path is genuine, but it is neither Mobile Safari nor Android Chrome. Playwright's bundled Chromium is worse for this — it decodes raw HLS natively, so it cannot reproduce the desktop failure at all. Live playback has no automated coverage on a real mobile browser.
- **the rev guard has a one-event window per track** (#1736): `atproto_record_rev` starts `NULL`, and ingest applies-and-learns rather than rejecting when it has no baseline — rejecting would silently drop legitimate edits from other clients. So each track's first update after the release is itself unordered. 6 of 1005 tracks have a rev as of August 9; the rest acquire one when they are next edited. Backfilling from each PDS record would close the window.
- **comment and list updates are still unordered** (#1736): the same last-writer-wins defect exists in `ingest_comment_update` and `ingest_list_update`. Only the track path was fixed, because that is the one that can strand audio bytes.
- **`_reference_count` cannot see `r2_url`** (#1735/#1736): the refcount that guards deletion matches `file_id`-shaped columns, so it cannot protect a row whose `r2_url` and `file_id` name different objects. `prune_revisions` now compensates locally; the general fix belongs in `_MEDIA_REFERENCES`.
- **seven tracks are still dead, and `audit_media_integrity.py` is not scheduled** (#1735/#1737): of the 20 broken by staged-cleanup deletion, 13 were recovered; the remaining 7 have no object in any of our buckets and no PDS blob, because they predate PDS mirroring. Not recoverable by us — the artists almost certainly still hold their source files, so the remedy is asking them to re-upload. The audit script exists and exits 1 on a missing object, but nothing runs it on a schedule yet.
- **the account-status reconciliation script has not been run against prod** (#1729): a dry run reports 5 artists whose `account_status` reason is `NULL` and would be filled in, with zero flags changed. Until it runs, those rows say an artist is hidden without saying why.
- **33 subjects await a call in the review queue** (recounted October 2, after the first decisions): 11 leaked or unreleased recordings of another artist from one account, where de-listing is undecided; about 16 that need someone to listen, mostly claimed covers; 3 unofficial remixes, waiting on a policy; and track 64, which reads as a mix but carries user report #5 from @vicwalker.dev.br. Still unset: how unofficial remixes are treated, and whether a whole-track match from an unrelated account is enough to label without listening.
- **uploaders of 17 wrongly flagged tracks were never told** (October 1): the old rule showed them a copyright badge on their own track in the portal, some for two months. The flags are cleared; no notice was sent, by decision that day. One uploader replaced the audio four times while flagged.
- **two tracks cannot be scanned**: AuDD cannot extract audio from track 123's 19 KB file, and track 930 has sat in `pending` since April with an `r2_url` that returns 404. Three private tracks are unscanned by design.
- **the status podcast renders again, on a new Gemini key** ([#2123](https://github.com/zzstoatzz/plyr.fm/issues/2123), October 10): from about October 1 Google answered every generation call on the old key's project with `403 project has been denied access`, though the key still listed models; why that project was denied was never learned. A key on a different project was set as `GOOGLE_API_KEY` on October 10 and the September 23 → October 10 episode rendered with `gemini-3.8-flash-tts`. The episodes for September 23 → October 2 and October 2 → 5 were never made; this one covers both windows. **If Gemini refuses, the run fails and there is no episode**: a fallback voice (Kokoro on the runner) was built and rejected the same day as below the bar for something published under the project's name. `google-genai` is still unpinned in `scripts/generate_tts.py`.
- **a review item cannot be annotated without closing it**: an internal mark is an `acknowledged` event with a reason, so undecided items carry no note. A fan-taping mark published through the labeler has been raised as an idea and is not built.
- **copyright spend is not on the live cost feed**: AuDD is computed from hardcoded plan constants and Claude image moderation is tracked nowhere. The five-minute labeler poll (`sync_copyright_resolutions`) also likely keeps the moderation database from scaling to zero; the Neon side is unconfirmed.
- **no per-actor authentication**: the moderation service trusts one shared `MODERATION_AUTH_TOKEN`, so the event log's `actor` is a claim rather than a verified identity. This is the gate on letting an agent *act* rather than propose, and on review genuinely not always being one person.
- **the DMCA surface is incomplete** ([#1715](https://github.com/zzstoatzz/plyr.fm/issues/1715)): the agent is registered and reachable at `dmca@plyr.fm`, but the site does not publish the notice requirements or a counter-notice procedure, and there is no repeat-infringer counter — takedowns are recorded per track in `moderation_events`, never aggregated per uploader. The published-agent half is additionally blocked on a non-residential address.
- `/costs` shows Cloudflare at $0 — upstream gap: CF line items aren't yet tagged `project=="plyr.fm"` in my-prefect-server, so the live feed can't attribute them (#1599).
- **skip handlers together with `seekto` have never been on a physical iPhone** (#1958, September 1; now true for everyone since the #2000 GA, prod `2026.0902.232901`): `seekbackward`/`seekforward` are registered next to the existing `seekto`, a combination none of the #1860–#1869 recipes tried, and iOS shows ±skip in place of ⏮/⏭ because of it. whether the lock-screen scrubber behaves differently with both is nate's phone to answer — and the flag that used to limit the blast radius is gone.
- **the iOS lock-screen scrubber cannot be dragged in the real app** ([#1870](https://github.com/zzstoatzz/plyr.fm/issues/1870)): metadata, times, and ⏮/⏭ all work; the scrubber never grabs on a physical iPhone under any of five media-session recipes, while SoundCloud's web player scrubs in the same Safari. the deciding experiment — a minimal page on a physical phone, or Web Inspector attached to the device — has not run yet; the code is deliberately parked at the #1860 state.
- iOS PWA audio may hang on first play after backgrounding
- audio may persist after closing bluesky in-app browser on iOS ([#779](https://github.com/zzstoatzz/plyr.fm/issues/779)) - user reported audio and lock screen controls continue after dismissing SFSafariViewController. expo-web-browser has a [known fix](https://github.com/expo/expo/issues/22406) that calls `dismissBrowser()` on close, and bluesky uses a version with the fix, but it didn't help in this case. we [opened an upstream issue](https://github.com/expo/expo/issues/42454) then closed it as duplicate after finding prior art. root cause unclear - may be iOS version specific or edge case timing issue.
