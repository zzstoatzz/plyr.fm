---
title: "remembered sign-in"
description: "what \"remember me for faster sign-ins\" does, and what it doesn't"
---

plyr.fm (next) has a setting called **remember me for faster sign-ins**. it's off by default. this page explains exactly what turning it on changes.

## the short version

with it off, every time you sign in, your account's server (your PDS) shows you an approval screen for plyr.fm, even if you approved it yesterday.

with it on, plyr.fm's server vouches that the sign-in really comes from plyr.fm. PDSes that support remembered approvals can then skip the approval screen when you sign in again. you still see the screen the first time, and again whenever plyr.fm asks for a permission you haven't approved before.

nothing else moves. your session lives in your browser, and everything you post, like or upload is written by your browser straight to your PDS. plyr.fm's server never sees your tokens and can't act as you.

## why it needs a setting at all

atproto OAuth has two kinds of apps:

- **public clients** can't prove who they are. anyone can copy a public client's id, so PDSes ask you to approve it every time. this is what plyr.fm uses by default.
- **confidential clients** prove who they are by signing each request to your PDS's sign-in endpoints with a key only they hold. because the PDS knows the request really came from that app, it can remember that you already approved it. it may also let the session last longer.

a key that only plyr.fm holds can't live in your browser, so a confidential sign-in needs a small piece of plyr.fm's server. that's the part you're opting into.

## what plyr.fm's server does

it signs one thing: a short-lived "this is plyr.fm" statement (a [`private_key_jwt` client assertion](https://atproto.com/specs/oauth#confidential-client-authentication)) that your browser attaches to its requests to your PDS's sign-in endpoints:

- starting a sign-in
- finishing a sign-in
- refreshing your session
- signing out

the statement names plyr.fm's client, names your account's authorization server as the audience (often your PDS; for bluesky-hosted accounts it's bsky.social), and expires within two minutes. plyr.fm's public key is published at `https://api.next.plyr.fm/oauth/jwks.json` so your PDS can check the signature.

## what stays in your browser

- the DPoP key that your session is bound to. your browser generates it and can't export it.
- your access and refresh tokens.
- every write to your account. plyr.fm's server doesn't proxy them.

the signer never receives any of these. what it does see, like any web server, is your IP address, along with which authorization server you're signing in to, each time you sign in or your session refreshes. plyr.fm doesn't store those, but if you run a single-person PDS, that pair is enough to tell it's you and when you're active.

one more trade-off: with the setting on, refreshing your session depends on plyr.fm's server being up. if it's down, or rate-limits a busy shared network, refreshes fail until it's back, and you may have to sign in again. with the setting off, plyr.fm's server isn't involved at all.

## why the signer isn't a skeleton key

the signer has no sign-in of its own to check, so it can't be a gate on its own: anyone who asks it the right way can get a "this is plyr.fm" statement. that's fine, because the statement by itself doesn't let anyone into your account:

- finishing a sign-in also takes an authorization code, and your PDS only sends codes to plyr.fm's own callback page
- refreshing a session also takes your refresh token and the DPoP key bound to it, and both stay in your browser

so what really protects a remembered sign-in is the same thing that protects any atproto sign-in: codes only go to plyr.fm's registered callback, and tokens are bound to a key your browser can't export. the signer's guards keep it cheap to run and hard to misuse:

- browsers only let the plyr.fm web app call it (this stops other websites, not scripts outside a browser)
- it rate-limits each address
- every statement is unique and expires in two minutes
- the audience must be a real atproto authorization server: plyr.fm checks that it publishes valid OAuth metadata before signing

## turning it on or off

it's in **settings → sign-in** on [next.plyr.fm](https://next.plyr.fm/settings) and only affects this device. it takes effect the next time you sign in; your current session keeps working as it is.

if plyr.fm ever has to replace its signing key, sessions made with this setting on end and you sign in again. sessions made with it off aren't affected.

to make your PDS forget its remembered approval, remove plyr.fm from the connected apps list on your PDS's account page.
