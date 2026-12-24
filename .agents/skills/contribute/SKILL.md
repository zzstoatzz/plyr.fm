---
name: contribute
description: Set up an external contribution to plyr.fm using a fork. Use for first-time contributor setup or fork-based pull requests; use change for work in the maintainer’s checkout.
metadata:
  author: zzstoatzz
  repo: https://tangled.org/plyr.fm/plyr.fm
---

# how to contribute to plyr.fm

## step 1: orient yourself

- `AGENTS.md` — layout, project rules, conventions
- `docs/STATUS.md` — active tasks and known issues
- `README.md` — what to install and the commands for each part

check [open issues](https://tangled.org/plyr.fm/plyr.fm/issues) for things to work on.

## step 2: fork and set up

```bash
curl -fsSL https://cli.tangled.org/install.sh | sh
tangled repo fork plyr.fm/plyr.fm
git clone https://tangled.org/<your handle>/plyr.fm && cd plyr.fm
just dev
```

the site opens at http://127.0.0.1:5174 and reads the live api, so a change to the site needs no backend and no keys.

## step 3: make your change

- branch from `main`
- for bug fixes, add a regression test

## step 4: validate

run the ones your change reaches:

```bash
just check        # the site and the code it shares with the iOS app
just check-app    # the iOS app
just check-api    # the api (needs zig and prek)
```

## step 5: open a PR

with the user’s authorization to publish, open a PR from your fork to `main` of `plyr.fm/plyr.fm` (`tangled pull create -R plyr.fm/plyr.fm`). describe what changed and why. CI on a fork's PR starts once a maintainer approves it.

PRs are the only way changes land.
