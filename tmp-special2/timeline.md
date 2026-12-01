# permissioned spaces: primary-source timeline

Every line below comes from git history or a release, with its source. Nothing else is a fact for this episode.

## the protocol and the hosts

- 2026-04-02: Bluesky starts the reference PDS's `permissioned-data` branch (bluesky-social/atproto d076958a5).
- 2026-05-19: zds, the Zig account host (PDS) that nate writes, gets its first commit (zds 62526f2).
- 2026-06-04 to 06-10: zds adds an experimental, flag-gated version of the permissioned data draft: routes gated June 4 (0aa7fff), space permission sets June 8 (6756bcc), the protocol member list removed June 9 (ab25aff). zds's first tagged release, v0.0.2 on June 10, lists it as experimental. This was the draft's early shape, not today's spaces.
- 2026-07-02: Bluesky merges Proposal 0016, "Permissioned data", into its proposals repo (bluesky-social/proposals abfc1a5, PR #94).
- 2026-08-20: zds switches to the published spaces alpha lexicons (zds d68e94d, release v0.3.0).
- 2026-09-29: the reference implementation replaces DPoP with HTTP message signatures for spaces (atproto b34848587). zds adopts the October 1 alpha on October 1 (zds 9de9a20, v0.4.0).
- 2026-10-22: zds starts advertising spaces support on describeServer (zds 9b97643).
- 2026-10-29: the October 29 alpha replaces "simplespace" with space policies; zds follows the same day (zds 9e98aea, v0.7.0).
- 2026-11-12: the November 12 alpha settles names ahead of beta, e.g. getSpaceCredential becomes authorizeSpaceSync (proposals 9270f9b; zds fab8583).
- 2026-11-13: nate's space-stream, which serves one space's records as a Jetstream-shaped stream, gets its first commits (space-stream a55e9a5).
- 2026-11-23 to 11-24: a space's address becomes at:space/ (reference 6d08d3671 on Nov 23; proposals PR #146 on Nov 24; zds 46257f7 on Nov 24).
- 2026-11-30: Bluesky merges spaces into the reference PDS's main branch ("Atproto spaces", #6031, 209184efa) and releases @atproto/pds 0.6.0 and @atproto/space 0.1.0. The 0.6.0 changelog: "Add support for permissioned spaces." Policies: personal space (only the authority), member space (a member list), managed space (an app decides each request through checkAccess).
- 2026-12-01: zds moves from the November 12 alpha to the reference PDS's first stable release, 0.6.0 (zds d7b8f80). Today is the public beta of permissioned spaces (nate's framing for this episode).

## next.plyr.fm (the rebuilt plyr.fm)

- 2026-11-02: next starts (#2280): a new backend and web app where your own app (browser or phone) writes your tracks straight into your account, and plyr.fm only reads them back. Uploads go to your account and play from there (#2284, Nov 3).
- 2026-11-03: from its second day, next puts closed audio in spaces, with plyr.fm as the app that decides who gets in (#2293, #2294). Spaces were built in from the start, not bolted on.
- 2026-11-13: next's iPhone app is built into plyr.fm's existing App Store slot (#2564); you can share a recording from Voice Memos straight into upload (#2599).
- 2026-11-25: plyr.fm announced next.plyr.fm publicly: "faster, cheaper backend more aligned w atproto ethos, more performant UI and native app clients, fun discovery mechanisms like next.plyr.fm/atlas" (STATUS.md). Anyone can try it now.
- next is not yet the live plyr.fm: plyr.fm and api.plyr.fm still serve the old site until the switch, when everyone signs in once more (STATUS.md, as of Nov 30).
- running cost: a fraction of the old site's (STATUS.md, COSTS.md checkpoint Nov 4).

## plyr.fm (the old site, and before next)

- 2026-06-08: plyr.fm PRs #1552 and #1557 build a probe: private audio written into a space on the artist's own account host, against zds's experimental draft. It was verified only on staging (#1568, "staging-only"). The June 10 production release carried the code, but no production account host had the surface, so no listener or artist could use it: at that release 0 of 908 tracks were private (#1575).
- 2026-07-20: #1685 aligns plyr.fm with Proposal 0016.
- 2026-08-14 and 08-21: #1856 binds credentials with DPoP; #1877 speaks the spaces alpha's createSpace.
- 2026-08-22: #1901 adds a list in the artist portal of people who can hear your closed tracks.
- 2026-08-23: #1930: plyr.fm never stores that membership; the space's host answers per credential.
- 2026-09-13: #2057: ordinary public plays stop asking about spaces.
- 2026-10-02: #2122 and #2124: HTTP message signatures, and sharing closed tracks restored on current hosts.
- 2026-10-28 and 10-29: #2233 keeps protected audio on the artist's own account host through spaces; #2247 only reports an account ready when every spaces permission is granted; #2248 moves to the October 29 space policies.
- 2026-11-25: #3012: next.plyr.fm speaks the new at:space/ address, so owners can play their own closed tracks again (they had been refused). The legacy site got the same fix November 30 (#3057).
- 2026-11-27: #3024: when a listener's account host can't open closed tracks, next.plyr.fm says so plainly instead of a generic error.
- 2026-11-29: #3026: on next.plyr.fm, edit track has one "who can listen" choice: everyone, supporters and buyers, or only you. Moving between them keeps the track's links and likes.
- 2026-11-30: #3055 and #3061: plyr.fm's own account moves to pds.plyr.fm, a zds instance plyr.fm runs, and the account plyr.fm uses to sync spaces lives there.
- 2026-11-30: #3051 and #3052: a receipt rule and a bazaar receipt checker, piloted for Alex's accounts only. No buy button yet.
- 2026-11-30: #3053: the core of voice notes: one recording sent into its own space. Nothing uses it yet.

## what is not true or not known (do not say)

- Do not say any listener or artist used closed audio in spaces in June, or that it was "on the live site" in any usable way.
- Do not say which hosts have switched spaces on today; that can't be verified from here.
- next.plyr.fm is not yet the live plyr.fm.
