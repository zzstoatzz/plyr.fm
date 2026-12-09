---
title: "set up with your own agent"
description: "let an AI agent you already use set up stores, links and who can listen"
---

if you use an AI agent (Claude, a coding agent, anything that can run
commands), it can set up your plyr.fm account for you: connect the store you
sell in, add your links, and choose who can listen to each track. plyr.fm
doesn't run an agent for you; you bring your own.

## what to send your agent

> set up my plyr.fm account using the skill at
> https://sites.wisp.place/plyr.fm/docs/agents/plyr-artist/SKILL.md

the [skill](https://sites.wisp.place/plyr.fm/docs/agents/plyr-artist/SKILL.md)
tells the agent how to get a small helper program and use it. if your agent
installs skills, it can install that file as one.

## what happens

1. **you approve a sign-in.** your agent sends you a link. it opens your own
   PDS's sign-in page, which lists exactly what the agent may do: change your
   tracks, who can listen to them, and your plyr.fm selling settings. nothing
   else, and plyr.fm never sees your password.
2. **it looks first.** it reads your tracks, links and stores and tells you
   what it found.
3. **it asks before each change to who can listen.** for every track it shows
   you what would change ("now: everyone. after: people who bought RX TAPES
   on bazaar") and waits for your yes.
4. **you sign it out.** when you're done, it revokes its sign-in. you can
   also revoke it any time from your PDS.

## what it can't do

- take payments or refunds. those happen in your store.
- make a track "only you", upload, or delete anything. do those on plyr.fm.
- open a track because of a plain buy link. only a store plyr.fm can check
  (bazaar, for now, with a small number of artists) unlocks a track when
  someone buys it.
