# flip day: plyr.fm → next

> **flipped 2026-12-13** (~07:20Z). plyr.fm and www.plyr.fm serve next's web app
> (pages project `plyr-fm-next`), api.plyr.fm points at `plyr-api-zig-canary`, #3087
> merged without its OTA half (installed builds only register `fm.plyr.next`), radio
> redeployed. final pass from prod first: 432 plays, 1 downloads-off audio file, 59
> track links, 1 unlisted setting. legacy fly machines are stopped (not destroyed),
> prod databases suspended, legacy workflows disabled. DNS before the flip is backed
> up on nate's mac (`~/tangled.org/_backups/plyr-fm-dns-2026-12-13.json`).
> left: teardown below after the week, the OTA half once a build registers `fm.plyr`,
> the leaflet `parts.page.mention.service` record, and the announcement (with Alex's album).

the step list for the day plyr.fm starts serving next. the reasoning for each step is in
[plan.md](plan.md) sections 3 and 4. steps marked **nate** need prod, DNS or account
access. everything else a thread can run.

## before the day (all next-only unless marked)

- [x] next accepts `https://plyr.fm` as a browser origin: api, jams, audio worker (#2977)
- [x] OTA from CI (#2978, EXPO_TOKEN set; first CI OTA b660394a)
- [x] osprey on AuDD directly (#2984), next no longer pulls prod's labels (#2987). next calls nothing on prod at runtime
- [x] next never reads prod's buckets; gated legacy audio is copied into next instead (D2, superseded 12-08)
- [x] labeler: `moderation.plyr.fm`'s PLC doc names next's key and `api.next.plyr.fm` (#3040, 11-29); bluesky reads it (#3049/#3050)
- [x] client code follows `SITE_URL` (#3083); next.plyr.fm keeps the old native client and 301s once plyr.fm is the site (#3085, dormant until then)
- [x] H1 moderators get a DM for each new report or scan flag (#3082); F2 status podcast publishes straight to pds.plyr.fm (#3084)
- [ ] F1 flip PR **#3087** (draft until the day; refreshed 12-10, keep merging main in): `SITE_URL` in core, `PUBLIC_SITE_URL` + pages guard + prod smoke in `check-svelte-next.yml`, `OAUTH_CONFIDENTIAL_CLIENT_ID` / `OAUTH_SIGNER_ORIGIN` in `fly.canary.toml`, `EXPO_PUBLIC_SITE_URL`, native redirect from `SITE_URL`
- [x] H2 comments and artists can be reported (#3106, 12-02; the nightly rehearsal opens the artist sheet signed in)
- [x] AI policy in the terms (#3086, 12-10)
- [x] moderation launch blocker: alerts and queue say what and why (#3153/#3154), written rules + moderators' MCP (#3163–#3171)
- [x] old gated tracks come over into spaces by themselves (#3161/#3164/#3166; supersedes D2)
- [ ] `next live rehearsal` green two nights running (red 12-06 to 12-09 on stale checks, fixed #3197/#3198; all four passed 12-10)
- [x] privacy page says what pds.plyr.fm is for (#3196)
- iOS public release is its own track (plan.md section 0): 1.0 is held by Apple's 2.1 request for a phone recording. TestFlight builds keep working through the flip. no installed build registers `fm.plyr` yet, so the OTA half of #3087 waits for a native build that registers both schemes
- [ ] **nate:** lower TTLs on `plyr.fm`, `www.plyr.fm` and `api.plyr.fm`
- [ ] **nate:** `fly certs add api.plyr.fm -a plyr-api-zig-canary`, so the cert is ready before DNS moves
- [x] dress rehearsal on next.plyr.fm (done 12-02, nightly part red since 12-06, see above; details in plan.md R1; sign-in/upload/jam/like/publish keep running nightly as `next live rehearsal`): `next catalog diff` clean (today: 1368/1389, remainder explained), plus the route × phone/desktop × light/dark × signed in/out matrix, an upload, a jam, radio, a third-party embed, `/track/1667` and a gated legacy track
- [x] announcement drafted (project `cutover/announcement.md`; nate edits before it goes out)

## the flip (nate, in order)

1. **freeze prod writes.** put up the maintenance banner on prod, then stop the `relay-api` worker so no new prod-only uploads or plays land.
2. **final imports into next** (threads can run these once prod is frozen):
   - `next import legacy plays` (idempotent; only adds new legacy plays)
   - `next catalog diff`, to confirm nothing new went missing
   - re-snapshot `legacy_track_links`, unlisted tracks and legacy playlists
   - `next copy legacy gated audio` (idempotent; copies any newly gated prod audio into `plyr-next-audio` for the owner's session to bring over)
   - `next copy legacy private audio` (idempotent; copies new downloads-off tracks into next's audio origin). it reads audio through api.plyr.fm, so run it while that host still serves prod
   - labels and takedowns from prod's labeler
3. **web on plyr.fm.** one PR, #3087, merged on the day (attach the domains first, then merge):
   - `check-svelte-next.yml` deploy: `PUBLIC_SITE_URL` becomes `https://plyr.fm`, and the "select Next Pages deployment" guard currently refuses a project whose domains include `plyr.fm`. flip it to require them.
   - `next/core/src/auth-config.ts` default `SITE_URL` becomes `https://plyr.fm`.
   - `next/backend/fly.canary.toml`: `OAUTH_CONFIDENTIAL_CLIENT_ID` → `https://plyr.fm/oauth-confidential-client-metadata.json`, `OAUTH_SIGNER_ORIGIN` → `https://plyr.fm`. remembered sign-ins from next.plyr.fm end; that's the accepted one-time re-sign-in.
   - `next/services/moderation/fly.toml`: `PLYR_SITE_URL` → `https://plyr.fm` (moderators' MCP links and key copy).
   - OTA with `EXPO_PUBLIC_SITE_URL=https://plyr.fm` only for phones on a build that registers `fm.plyr`; none exists yet, so skip this half until one ships.
   - keep next.plyr.fm serving `oauth-native-client-metadata.json`, so installed TestFlight builds keep signing in until they update, and redirect its pages to plyr.fm.
   - **nate:** attach `plyr.fm` and `www.plyr.fm` to the `plyr-fm-next` pages project. keep prod's pages project intact for rollback.
4. **api on api.plyr.fm.** **nate:** point DNS at `plyr-api-zig-canary`. it already answers `/audio/{id}`, `/tracks/{id}`, `/oembed` and `/radio/*`. keep `api.next.plyr.fm` as an alias. `SPACE_SERVICE_DID` stays `did:web:api.next.plyr.fm`, because space uris are baked into records. every `next.*` host keeps answering after the flip: `next.plyr.fm` pages 301 to plyr.fm but its native client document stays (old TestFlight builds), `api.next.plyr.fm` and `jams.next.plyr.fm` keep serving as-is because they are DIDs (`did:web:api.next.plyr.fm` for spaces, the labeler and the `#plyr_appview` scope audience; `did:web:jams.next.plyr.fm`), not just urls. don't redirect them.
   - `did:web:api.plyr.fm` (prod's, used only by leaflet's plyr.fm mention search: 5 doc fetches and 0 searches in 14 days) stops resolving once the zig api answers `api.plyr.fm/.well-known/did.json` with next's document. dropping it: **nate** deletes the `parts.page.mention.service` record from plyr.fm's repo on the day so leaflet stops offering the search.
5. **radio.** **nate:** deploy `plyr-radio` at the #2848 pin with `PLYR_PRESENCE=off`.
6. **labeler.** nothing to do (done 11-29). prod's `transparency.py` stops posting as `moderation.plyr.fm` when prod stops; the herald keeps posting.
7. **smoke**, in a real browser and on the phone: sign in on web with "remember me" on and once with it off, playback, radio, an embed, `plyr.fm/track/1667`, a bluesky link card, an upload. the first sign-ins are the canary for PDSes caching the old oauth metadata.
8. **docs** (can be done before the day). in Cloudflare DNS for plyr.fm: TXT `_wisp.docs.plyr.fm` = `did:plc:vs3hnzq2daqbszxlysywzy54`, and point `docs.plyr.fm` (CNAME, unproxied) at `28edf4bc58af804c.dns.wisp.place` in place of the old docs pages project. wisp checks every 10 minutes; `deploy-next-docs.yml` already deploys the site and maps the domain.
9. **announce.**
10. the status podcast already publishes straight to pds.plyr.fm (#3084); after the flip, check that Monday's episode shows up on plyr.fm.

## rollback window

- prod machines are scaled to zero but not destroyed, prod neon is frozen but alive, and the old pages project is kept.
- to roll back: point DNS for `plyr.fm` and `api.plyr.fm` back, then `fly scale count` relay-api back up.
- rollback can't undo two things. records users wrote through next stay theirs, and prod's jetstream ingests them on restart. uploads that only exist in `plyr-next-audio` would look broken on prod. keep the window short.
- watch logfire for 404s on legacy routes and failed sign-ins. the next alerts (ingester silent, api 5xx, worker errors) already go to discord and phi.

## teardown (after the window)

turn off the legacy github workflows first, or they go red against destroyed apps: scheduled `export-costs` (hourly, prod db), `staging-machines` (hourly, wakes relay-api-staging) and `build-atlas` (daily, prod db + turbopuffer); on push `deploy-staging` → `integration-tests`, `deploy-redis`, `deploy-moderation`, `deploy-storybook`, `e2e-private-media`, plus `deploy-prod`, `deploy-transcoder`, `deploy-radio`, `rescore-copyright-scans`, `run-moderation-loop`, `test-backend`, `test-storybook`, and the old `upload-audio.yml` (prod dev tokens). a thread deletes them in one PR. rename the `plyr-stg` neon project, make `next-zig` its default branch and suspend staging's `main` (no connection strings change). destroy `relay-api`, `relay-api-staging`, `plyr-transcoder`(+staging), `plyr-redis`, `plyr-redis-stg` and `plyr-moderation`. delete the staging/dev neon projects and the `audio-private-staging` / `audio-staging` buckets. freeze `plyr-prd` as an archive. cancel the turbopuffer, modal and replicate keys. keep `audio-prod` and `images-prod` forever, and keep `audio-private-prod` until the final `next copy legacy gated audio` / `next copy legacy private audio` runs after the freeze, then archive it with prod.
