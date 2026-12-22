---
title: "sell through your store"
description: "people who buy your audio in your store can play it on plyr.fm"
---

if you sell a track or album in a store plyr.fm supports, the people who buy it
can play it here too. everyone else sees the track and a link to buy it.

the store handles the sale, the price and any refund. plyr.fm takes no
payments. it only checks the buyer's receipt. a track that only buyers can play
is kept in a [permissioned space](/glossary/#permissioned-space) on your PDS, and
plyr.fm doesn't send your store a copy.

## supported stores

| store | what you need |
| --- | --- |
| [bazaar](https://bazaaar.leaflet.pub/3n36rkw7n322i) | your bazaar's web address, and the account it sells from |

you can still add a buy link to bandcamp, ko-fi or your own site, but buying
there won't unlock the track on plyr.fm.

## set it up

1. in [get paid](https://plyr.fm/get-paid), under **stores**, connect your store. this
   doesn't change who can listen.
2. on a track or album, set who can listen to **people who bought it**.
3. pick what they have to buy. something you sell under the same name is picked
   for you. if a track is sold alone and on an album, pick
   the track so that buying either one unlocks it. if you pick the album, people who
   bought only the track can't play it.

uploading a whole album? set it once, for the album. a track you also sell alone
opens for people who bought just that track too.

[your own agent](/agents/) can do this for you.

## buying and refunds

- buyers have to be signed in to your store with their atmosphere account when
  they check out, then sign in to plyr.fm with the same account. a guest
  checkout won't work.
- after a refund, the buyer can keep listening unless your store cancels the
  receipt.

## what a store needs

for people who build stores: plyr.fm needs a checker for each store's receipt
format. to have one added, your store needs to:

- write a public receipt record to the buyer's repo when they buy.
- sign the receipt with a key in the store's DID document. the signature must
  cover the buyer's DID, what they bought and when. plyr.fm ignores unsigned
  fields.
- publish each album or track for sale as a public record, and name its at-uri
  in the receipt. an album's receipt also lists its tracks, under the signature.
- have a page for each item, for plyr.fm's buy button to link to.
- delete or cancel the receipt if a refund should end access.

then [open an issue](https://tangled.org/plyr.fm/plyr.fm/issues) with the
format and a real receipt. your store doesn't need to call plyr.fm.
