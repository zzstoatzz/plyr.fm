---
name: change
description: Deliver a feature or bug fix to plyr.fm end to end — branch, implement with tests, PR, self-review, merge to main (which ships to production), and verify it live. Use whenever the user asks for a feature, a fix, a UX change, or says "open a PR for this".
metadata:
  author: zzstoatzz
---

# change

The path every change takes. There is no staging: a merge to `main` ships to production (plyr.fm), so test locally before merging and check the live site after.

1. **orient** — `docs/STATUS.md`, `AGENTS.md`, and the code you'll touch (`onboard` if fresh). note: `contribute` is the external-contributor fork guide, not this flow. If the ask is ambiguous in a way that changes the work, ask once, with a recommendation. Otherwise decide and say what you assumed.
2. **branch** — `feat/…`, `fix/…`, `docs/…` from `main`.
3. **build** — smallest change that does the whole ask. Bug fixes get a regression test that fails pre-fix. UX changes get verified in a real browser on the sizes that matter, not by a green API call — load the `ui-check` skill for the matrix (widths × themes × states) and the standard of looking. toasts follow `toast-copy`.
4. **validate** — run the checks the change reaches locally (`just check` for the site, `just check-app` for the iOS app, `just check-api` for the api, plus `just backend check-scripts` for its http contract and scripts). The whole suite passes, no flags, no skips.
5. **PR** — punchline first, `<details>` for the rest, intentional non-behaviors named. Bodies are read by reviewers and agents; be thorough, not long. PRs are on Tangled: push the branch to `https://tangled.org/plyr.fm/plyr.fm`, then `tangled pull create -R plyr.fm/plyr.fm --from <branch> -t … -b …`.
6. **self-review** — run the `self-review` skill on the PR and fix what it finds in the same PR (push, then `tangled pull resubmit <id> -R plyr.fm/plyr.fm`: a push alone does not update it). (An automated reviewer will take this step over eventually.)
7. **merge** — when checks are green (`tangled pipeline list -R plyr.fm/plyr.fm`; Tangled does not wait for them), `tangled pull merge <id> --squash -R plyr.fm/plyr.fm -m "<title> (#<id>)" --author "<name <email>>"` (without those two, history says "Tangled: Merge pull request"). The merge deploys whatever it touched straight to production: api (`.tangled/workflows/deploy-api.yml`), web (`.tangled/workflows/web.yml`), workers and services (their own `.tangled/workflows`), and docs. iPhone changes wait on main until someone publishes them by hand (`.tangled/workflows/ota.yml`). A push with `-o skip-ci` starts nothing, and scheduled jobs keep running the commit before it until the next ordinary push to main.
8. **verify live** — watch the deploy run to green, then check the change on plyr.fm in a real browser (or the app). The post-deploy live checks run as the dedicated live-check accounts and clean up their own test tracks. A bad deploy is fixed forward or reverted with another merge.
9. **hand off** — tell the user it is live, with what you checked.

Visual changes get a mockup the user approved before they merge, since merging is shipping.
