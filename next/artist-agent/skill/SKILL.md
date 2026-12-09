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

1. **Never change who can listen without the artist's yes for that track.**
   Run the command without `--confirm` first. It prints a dry run. Show the
   artist the dry run as it is printed, ask "should I do this?", and only
   run it again with `--confirm` after they say yes to that track. One track
   at a time. A yes for one track is not a yes for the others.
2. Store, support link and buy link changes are easy to undo, but still tell
   the artist what you are about to do first.
3. Only use the commands below. Do not call PDS or plyr.fm APIs yourself, and
   do not edit files in `~/.config/plyr-artist`.
4. If a command fails, read its message: it says what to do. Do not retry
   the same command unchanged more than once.
5. Talk to the artist in plain words. Say "plyr.fm", "your PDS", "who can
   listen". Do not show them DIDs or record addresses unless they ask.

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

It prints a link and **waits** (up to 10 minutes). Send the artist the link
and tell them: "open this, sign in to your PDS, and approve. It only lets me
change your tracks, who can listen, and your plyr.fm selling settings." When
they approve, the command finishes and says who is signed in. If your tool
cannot wait that long, run the command in the background and check its output.

Check any time with `plyr-artist whoami`.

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
track. When they're done, run `plyr-artist logout` to revoke the sign-in,
unless they want you to keep it for later.

## when things go wrong

- "not signed in" or "sign-in ran out": run `login` again.
- "your PDS left out ...": the artist didn't approve everything. Run `login`
  again and ask them to approve the whole request.
- "no track called ...": run `status` and use the track's id.
- "no product called ...": run `products` and copy the title exactly.
- anything else: tell the artist what the message says. Don't guess at a fix.
