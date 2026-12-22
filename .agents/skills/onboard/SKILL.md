---
name: onboard
description: get up to speed on the project quickly
---

# onboard

get up to speed on the project quickly.

## read, in this order

1. **docs/STATUS.md** — vision, recent work, current focus, known issues. deep history lives in `.status_history/`
2. **AGENTS.md** — rules, stack, structure (auto-loaded, but honor it)
3. **memory, when available** — read the session memory index for context the repo does not hold; do not assume every assistant has one
4. `git log --oneline -15` and `git status` — what's moving and any work in progress
5. `tangled issue list -R plyr.fm/plyr.fm` — open priorities
6. `docs/internal/` — the organized knowledge base, when a subsystem comes up

## how work happens here

- features and fixes follow the `change` skill: branch → build with tests → local verify (`ui-check` for UI) → PR → `self-review` → merge (= production) → verify live
- there is no staging. merging to `main` ships to production (plyr.fm); test locally first. "shipped" means merged, deployed and checked live
- project skills live in `.agents/skills`; use `docs/internal/tools/skills.md` as the catalog if the session does not list them

## then

if the user supplied a task, continue with it after orientation. otherwise propose the next best step from current focus, known issues, or in-progress work.

## tone

- action-oriented and specific
- concisely curious about existing decisions and trade-offs (don't assume, ask)
