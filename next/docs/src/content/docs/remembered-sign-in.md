---
title: "remembered sign-in"
description: "what \"remember me for faster sign-ins\" changes, and what plyr.fm's server can see"
---

**remember me for faster sign-ins** is in [settings](https://plyr.fm/settings), under **sign-in**. it's off by default.

turn it on and you can usually skip the "allow plyr.fm?" screen when you sign in again. you can also stay signed in for longer.

it applies to one browser, from the next time you sign in there.

## what changes

when you sign in, you approve plyr.fm with your account host (your PDS: Bluesky, or wherever your account lives).

| | off | on |
| --- | --- | --- |
| approval screen | every sign-in | the first time, and when plyr.fm asks for a new permission |
| how long you stay signed in | up to 2 weeks | your account host decides, with no set maximum |

these are the limits in the [atproto OAuth spec](https://atproto.com/specs/oauth#tokens-and-session-lifetime). your account host can be stricter. it can also still ask for your password.

## why

anyone can build an app that calls itself plyr.fm. with the setting off, your account host has no way to check, so it asks you every time and keeps the session short.

with it on, plyr.fm's server signs a short note for each sign-in request, using a key only it has. your account host checks the note against [plyr.fm's public key](https://api.plyr.fm/oauth/jwks.json). OAuth calls this a [confidential client](https://atproto.com/specs/oauth#confidential-client-authentication).

## what plyr.fm's server sees

your browser asks the server for a note when you sign in, when your session refreshes, and when you sign out. the server sees your IP address and the address of your account host. it uses the IP address to limit requests and doesn't save it. if you're the only person on your PDS, its address is enough to identify you.

the server never gets your password, your session tokens or the key they're tied to. the tokens and key stay in your browser, and your browser writes to your account directly. a note can't open your account without them.

## the downside

your browser needs plyr.fm's server to refresh your session. if the server is down when that happens, you may have to sign in again. the same goes if plyr.fm replaces its signing key.

## turning it off

switch it off in settings, then sign out and back in. you'll see the approval screen at every sign-in again.

disconnecting plyr.fm from your account host's settings ends the session, but the host may still remember that you approved it.
