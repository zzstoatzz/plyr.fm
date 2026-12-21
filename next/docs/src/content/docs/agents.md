---
title: "set up with your own agent"
description: "let an AI agent you already use set up stores, links and who can listen"
---

an AI agent can set up selling on plyr.fm: connect your store, add your support
and buy links, and choose who can listen to each track. it has to be able to run
commands, like Claude Code.

## start

send your agent this:

> set up my plyr.fm account using the skill at
> https://docs.plyr.fm/agents/plyr-artist/SKILL.md

the [skill](https://docs.plyr.fm/agents/plyr-artist/SKILL.md) has it download a
helper program, which needs Node.js 22 or newer.

## what happens

1. your agent sends you a sign-in link. open it on the computer the agent is
   running on. your PDS shows what you're allowing: changes to your tracks, who
   can listen to them, and your plyr.fm selling settings.
2. the agent reads your tracks, links and stores, and tells you what it found.
3. the skill tells it to ask before every change. when changing who can listen, it
   shows you the change first, like "now: everyone. after: people who bought RX TAPES
   on bazaar".
4. when you're done, tell it to sign out. you can also end its session from
   your PDS.

## what it can't do

- upload or delete tracks, or make one "only you". do those on plyr.fm.
- take payments or give refunds. your store does that.
- open a track to buyers from a store plyr.fm doesn't support. see
  [sell through your store](/stores/).
