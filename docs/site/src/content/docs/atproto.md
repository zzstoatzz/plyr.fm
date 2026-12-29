---
title: "plyr.fm and atproto"
description: "one login for many apps, why they work together, and how you choose who a track is for"
---

with most apps, you make a new login for each one, and what you do in one stays
there. plyr.fm is built on [atproto](https://atproto.com), where one login works in
many apps, and those apps can all work with the same things.

## one login

you sign in with an [atmosphere account](https://atproto.com/guides/account-management):
one login that works here, on [Bluesky](https://bsky.app) (a microblogging app,
like Twitter), and on every other app built on atproto, like one email address
works in any mail app.

no account yet? [create one here](https://plyr.fm/login?create) and you'll come
back signed in. it's hosted by [selfhosted.social](https://selfhosted.social/info),
which is free and community-run. you don't need a Bluesky account, and you don't
need any account to listen.

## apps work together by default

when you publish a track here, it's saved to your account. a post on Bluesky is
saved to its author's account the same way. every app can read what's public, so
nobody has to connect one app to another first.

say you publish a track. someone posts it, someone puts it in their blog,
someone's listening history logs a play. those are different people in different
apps, and all of it shows up on the track's page on plyr.fm:

<ul class="apps">
  <li><img src="/media/apps/bluesky.webp" alt="" width="28" height="28" /><span><a href="https://bsky.app">Bluesky</a> a post</span></li>
  <li><img src="/media/apps/leaflet.webp" alt="" width="28" height="28" /><span><a href="https://leaflet.pub">Leaflet</a> a blog post</span></li>
  <li><img src="/media/apps/teal.webp" alt="" width="28" height="28" /><span><a href="https://teal.fm">teal.fm</a> a play</span></li>
</ul>

these are only examples. plyr.fm doesn't keep a list of apps to look for, so one
that comes out tomorrow can show up there too. it works in the other direction as
well: any app can find public tracks from plyr.fm and do something new with them.

## you choose who it's for

not everything is for everyone. you pick who each thing is for, and that decides
where in your account it's kept.

| who it's for | what other people get |
| --- | --- |
| **everyone** | they can find it and play it, here or in other apps |
| **people you choose** | they can see the title and cover, but only the people you chose can play it |
| **only you** | nothing. it doesn't show up for them |

things for everyone go in the public part of your account. anything else goes in a
[permissioned space](/glossary/#permissioned-space): a part of your account that
opens only for the people you let in. for a track you share with some people, that's
the audio. for something only you can see, it's the whole thing.

- a **track** can be for any of the three. [who you can choose](/artists/#who-can-listen)
  includes people who bought it and people you name.
- an **album** can be for everyone or people you choose.
- a **playlist** can be for everyone or only you.

## what a track looks like

the server that hosts your account is called a PDS. a track is saved there in two
parts: a **record**, which is a short bit of text with the title, tags and so on,
and **blobs**, which are the files, like the audio and the cover.

this is the record for [a real track](https://pds.ls/at://did:plc:xbtmt2zjwlrfegqvch7fboei/fm.plyr.track/3n5574ihkqk2i).
`audioBlob` points to the audio, a 38 MB file:

```json
{
  "$type": "fm.plyr.track",
  "title": "SARAH CLAUSEN & CAROLINE JESALVA",
  "artist": "nate",
  "album": "ELASTIC ARTS HOLIDAY PARTY",
  "tags": ["live"],
  "duration": 2278,
  "fileType": "m4a",
  "audioBlob": {
    "$type": "blob",
    "ref": { "$link": "bafkreigmfaqd4l57prqjtlcx6pl5ehrblcsfkd4kfmdjreqe7i6spztcbm" },
    "mimeType": "audio/x-m4a",
    "size": 38248510
  },
  "createdAt": "2026-12-20T23:41:00.614Z"
}
```

building something with this? start with
[how plyr.fm works](/developers/how-it-works/) and the [lexicons](/lexicons/).
