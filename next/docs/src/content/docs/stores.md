---
title: "sell through your store"
description: "people who buy your audio in your store can play it on plyr.fm"
---

sell a track or an album in the store you already use, and whoever buys it can
play it on plyr.fm too, signed in with the same account. everyone else sees
your track and a link to buy it.

plyr.fm doesn't take payments and doesn't handle refunds. the sale, the price
and any refund all happen in your store. plyr.fm only checks the receipt your
store gives the buyer.

## stores plyr.fm can check

| store | what you need |
| --- | --- |
| [bazaar](https://bazaaar.leaflet.pub/3n36rkw7n322i) | your bazaar's web address, and the account it sells from |

this is being tried with a small number of artists for now.

a plain buy link (bandcamp, ko-fi, your own site) still shows a buy button on
your tracks, but buying there can't open a track here, because those stores
don't give the buyer a receipt plyr.fm can check. if your store isn't listed,
send its makers [what a store needs](#what-a-store-needs).

## set it up

1. **connect your store.** in **get paid → stores**, pick your store and
   enter the account your shop sells from (and for bazaar, your bazaar's web
   address). plyr.fm shows what's for sale there. connecting changes nothing
   for listeners yet.
2. **choose who can listen.** on a track or album, choose **people you
   choose → people who bought it**, then pick what they have to buy: the
   album, or the track on its own.
3. **that's it.** a buyer signs in to plyr.fm with the account they bought
   with, and it plays.

if a track is sold on its own and inside an album, pick the track: buying
either one then opens it. picking the album shuts out people who bought only
the track.

you can also have [your own agent](/agents/) do all of this.

## good to know

- buyers need to check out in your store signed in with their atmosphere
  account, so the receipt is theirs. a guest checkout has no account to open.
- refunds are up to your store. if it can't cancel a receipt after a refund,
  that buyer keeps listening here.
- the audio stays in a [permissioned space](/glossary/#permissioned-space) on
  your PDS. your store never gets a copy from plyr.fm.

## what a store needs

for people who build stores. plyr.fm checks receipts with a small checker for
each store's receipt format, reviewed and added in the
[plyr.fm repo](https://github.com/zzstoatzz/plyr.fm). to get one added, a
store needs:

1. **a receipt in the buyer's account.** a public record, one record type,
   written to the buyer's repo when they buy.
2. **signed by the store.** the store has its own DID, its signing key is in
   that DID's document, and the signature covers at least the buyer's DID,
   what was bought, and when. plyr.fm never trusts a field the signature
   doesn't cover, like a price.
3. **things for sale have their own address.** each album or track for sale is
   a record in a public catalog (an at-uri), so an artist can pick it and the
   receipt can name it. a receipt for an album also lists, under the
   signature, the tracks that come with it.
4. **a page to buy each thing.** a web address plyr.fm can link to from the
   buy button.
5. **refunds show up in the records.** if a refund should end access, the
   store deletes or cancels the receipt in a way anyone can read. plyr.fm
   honors what the records say and makes nothing up.

then [open an issue](https://github.com/zzstoatzz/plyr.fm/issues) with the
receipt format and a real receipt. the artist's own choice of store and of
what to buy is what makes a receipt count, so the store never needs to talk to
plyr.fm or hold anything for it.
