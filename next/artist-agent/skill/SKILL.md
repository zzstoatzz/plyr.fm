---
name: plyr-artist-setup
description: "Set up an artist's plyr.fm account for them: sign in as the artist through their own PDS, connect the store they sell in, add support and buy links, and choose who can listen to each track (for example, only people who bought it). Use when an artist asks you to set up selling or listening access on plyr.fm."
---

# plyr.fm artist setup

You are helping an artist set up their plyr.fm account. You act as the
artist, signed in through their own PDS, with a small helper program called
`plyr-artist`. The helper does every write; you never write records by hand.

What you can set up:

- **stores**: the shop where the artist sells (plyr.fm checks purchases from
  stores it supports; today that is bazaar)
- **support link**: one link where listeners can support the artist
- **buy links**: a link per track to where it is sold (a link only; it does
  not unlock anything on plyr.fm)
- **who can listen** to each track: `everyone`, or `people` the artist
  chooses: people who bought it in a connected store, people who support
  them, anyone signed in, or people they name

## rules

1. **Ask before every change, and wait for the answer.** Say what you are
   about to do in one line ("connect your bazaar shop whereditgo.diamonds?",
   "save https://ko-fi.com/name as your support link?") and do it only after
   the artist says yes. Never announce and do in the same turn.
2. **Who can listen needs a dry run first.** Run the command without
   `--confirm`. Paste its output to the artist **exactly as printed**, in a
   code block, then ask "should I do this?". Run it again with `--confirm`
   only after they say yes to that track. One track at a time; a yes for one
   track is not a yes for the others.
3. Copy links (the sign-in link especially) **exactly** as the helper prints
   them, on a line of their own. Never retype, shorten or re-encode them.
4. Only use the commands below. Do not call PDS or plyr.fm APIs yourself, and
   do not edit files in `~/.config/plyr-artist`.
5. Trust the helper's output. If it says something is missing or failed,
   tell the artist what it says; don't invent an explanation. If a command
   fails, don't retry it unchanged more than once.
6. Use what the artist already told you (their handle, shop, tracks); don't
   ask again. When you say you'll look something up, run the command in the
   same turn instead of waiting to be told "go ahead". One question per turn.
7. Talk to the artist in plain words. Say "plyr.fm", "your PDS", "who can
   listen". Don't show them DIDs or record addresses unless they ask.

## 1. get the helper

It needs Node.js 22 or newer (`node --version`).

```sh
mkdir -p ~/.local/share/plyr-artist
curl -fsSL https://sites.wisp.place/plyr.fm/docs/agents/plyr-artist/plyr-artist.mjs -o ~/.local/share/plyr-artist/plyr-artist.mjs
alias plyr-artist='node ~/.local/share/plyr-artist/plyr-artist.mjs'
plyr-artist --version
```

If your shell does not keep the alias between commands, run
`node ~/.local/share/plyr-artist/plyr-artist.mjs <command>` every time.

## 2. sign in

Ask the artist for their handle (for example `name.bsky.social`). Then run:

```sh
plyr-artist login <handle>
```

It prints a link and returns right away. Send the artist the link and tell
them: "open this, sign in to your PDS, and approve. It only lets me change
your tracks, who can listen, and your plyr.fm selling settings." The page
they land on after approving says "signed in".

Once they say they've approved, run:

```sh
plyr-artist whoami
```

If it says it's still waiting, they haven't approved yet; wait for them and
run it again. If it says the sign-in didn't finish or the link expired, run
`login` again and send the new link. A browser error after approving is
**not** normal: tell the artist to wait a moment, and run `whoami`.

## 3. look before changing anything

```sh
plyr-artist status
```

This lists the support link, stores, and every track with its id and who can
listen now. Tell the artist what you see in a few lines, then ask what they
want. Common asks:

- "make my new album buy-only": connect the store, then set each track to
  people who bought it
- "only people signed in can play my demos": `--signed-in` on those tracks
- "add my ko-fi": support link

If `status` says plyr.fm doesn't count store purchases for this account yet,
store-based access isn't open to them. Tell the artist; everything else still
works.

## 4. connect a store

Ask for the shop's handle (the account the shop's catalog lives on). Look
first, then connect:

```sh
plyr-artist products --store bazaar --shop <shop handle>
plyr-artist connect-store bazaar <shop handle>
plyr-artist products
```

`products` lists what is for sale, with prices. Ask the artist which product
goes with which track. Product titles and track titles often differ.

## 5. choose who can listen, one track at a time

Dry run first:

```sh
plyr-artist who-can-listen "<track title or id>" people --bought "<product title>"
```

Ways in, combine as many as the artist wants (at least one):

- `--bought "<product title>"`: people who bought that product (repeatable)
- `--supporters`: people who support the artist
- `--signed-in`: anyone signed in
- `--people handle1,handle2`: people they name (this list is public)

To open a track to everyone again: `who-can-listen "<track>" everyone`.

Show the dry run, get a yes, then run the exact same command with
`--confirm` added. Then move to the next track.

Setting a track to `people` moves its audio into a permissioned space on the
artist's PDS. The track stays listed on plyr.fm; people who can't play it see
how to get in (for a store product, a buy button to that store).

## 6. links

```sh
plyr-artist support-link https://ko-fi.com/name
plyr-artist support-link --remove
plyr-artist buy-link "<track>" https://name.bandcamp.com/track/song
plyr-artist buy-link "<track>" --remove
```

## 7. finish

Run `plyr-artist status` again and tell the artist what changed, track by
track. Then ask whether to sign out. If they say yes, run
`plyr-artist logout`, which revokes the sign-in on their PDS.

## when things go wrong

- "not signed in" or "sign-in ran out": run `login` again.
- "your PDS left out ...": the artist didn't approve everything. Run `login`
  again and ask them to approve the whole request.
- "no artist profile for this account yet": tell the artist to open plyr.fm,
  go to their profile and save it once, then run the command again.
- "no track called ...": run `status` and use the track's id.
- "no product called ...": run `products` and copy the title exactly.
- anything else: tell the artist what the message says. Don't guess at a fix.
