---
title: "uploading from your own app"
description: "sign in with plyr.fm's permission set and publish tracks from another app or tool"
---

an app or script can publish tracks to plyr.fm for its user the same way the
plyr.fm app does: it signs the user in with atproto OAuth, writes a
`fm.plyr.track` record to their PDS, and, for big or lossless files, hands the
audio to plyr.fm storage first. there are no plyr.fm API keys or developer
tokens.

the plyr.fm app's own upload code is the reference:
[`packages/core/src/publishing`](https://tangled.org/plyr.fm/plyr.fm/tree/main/packages/core/src/publishing)
(`upload-queue.ts` runs the steps below, `upload-transport.ts` talks to storage).

in python, or from a shell, `plyrfm` already does all of this, flac included:
`uvx plyrfm tracks upload song.flac "title"`. see
[python and the command line](/developers/python/).

## sign in

ask for plyr.fm's permission set in your OAuth scope:

```
atproto include:fm.plyr.authFull?aud=did:web:api.plyr.fm%23plyr_jams blob:*/*
```

- `include:fm.plyr.authFull` covers writing `fm.plyr.*` records and asking
  plyr.fm storage to take an upload (`rpc:fm.plyr.upload.authorize`). its
  definition is published at
  [`lexicons/permission-sets/fm.plyr.authFull.json`](https://tangled.org/plyr.fm/plyr.fm/blob/main/lexicons/permission-sets/fm.plyr.authFull.json).
- `aud` names plyr.fm's coordinator service, `did:web:api.plyr.fm#plyr_jams`
  (`#` written as `%23`). it is listed in
  [api.plyr.fm's DID document](https://api.plyr.fm/.well-known/did.json).
- `blob:*/*` lets you put the audio and cover art on the user's PDS.

if your app only writes a few collections, you can ask for those parts on
their own instead of the whole set: `repo:fm.plyr.track` and
`rpc:fm.plyr.upload.authorize?aud=did:web:api.plyr.fm%23plyr_jams` are the
two an upload needs.

the account must have accepted plyr.fm's terms once, on plyr.fm. until then
storage answers `403` with `{"error":"TermsRequired"}`.

## where the audio goes

| the file | where it goes |
| --- | --- |
| mp3, aac or m4a (AAC), up to 100 MB | a blob on the user's PDS, as the track's `audioBlob`. no plyr.fm storage step. |
| mp3, aac or m4a (AAC), over 100 MB | plyr.fm storage, as is |
| wav, flac, aiff, ogg, webm, up to 100 MB | both: the original is a blob on the user's PDS, as `audioBlob`, and plyr.fm storage makes a 320k mp3 to play |
| wav, flac, aiff, ogg, webm, over 100 MB | plyr.fm storage, which keeps the original and makes the mp3 |

100 MB here is 104,857,600 bytes, the most the track lexicon allows in
`audioBlob`. some PDSes take less: `blobUploadLimit` in
`com.atproto.server.describeServer` says how much. past that, use storage.

storage takes files up to 1,536 MiB (1,610,612,736 bytes). a long DJ set
recording almost always goes through storage.

## the small-file path

1. upload the audio with `com.atproto.repo.uploadBlob`.
2. write the track with `com.atproto.repo.createRecord`, collection
   `fm.plyr.track`, with `title`, `artist`, `fileType`, `createdAt` and the
   blob as `audioBlob`.

plyr.fm sees the record within seconds, checks the audio, and lists it.

## the storage path

storage is plyr.fm's coordinator, at `https://jams.next.plyr.fm`. pick the
track's record key first: the upload is tied to that exact record.

1. **get a service token.** call `com.atproto.server.getServiceAuth` on the
   user's PDS with `aud=did:web:api.plyr.fm#plyr_jams` and
   `lxm=fm.plyr.upload.authorize`.
2. **authorize.** `POST /v1/uploads/authorize` with JSON:

   ```json
   {
     "serviceToken": "<the token>",
     "uploadId": "<a new uuid v4>",
     "recordUri": "at://<user did>/fm.plyr.track/<rkey>",
     "sizeBytes": 734003200,
     "contentType": "audio/mpeg",
     "fileType": "mp3",
     "visibility": "public",
     "downloadPolicy": "open"
   }
   ```

   wav, flac, aiff, ogg and webm also need
   `"processing": {"recipe": "mp3-320k-44100-v1", "outputBudget": <bytes>}`,
   the most bytes the mp3 may take (core's `outputBudget` works it out from
   the duration). the answer is `{uploadUrl, capability, expiresAt}`. send
   `Authorization: Bearer <capability>` to every request below, and authorize
   again before `expiresAt` (at most ten minutes away).
3. **start.** `POST {uploadUrl}`. the status it returns has `partCount` and
   `partSizeBytes` (10 MiB, 10,485,760 bytes).
4. **send the parts.** `PUT {uploadUrl}/parts/{n}` for each part, numbered from
   1, with the file's bytes for that part and its `Content-Type`. each answer is
   `{number, sha256}`. a failed part can be sent again.
5. **finish.** `POST {uploadUrl}/finish`, then `GET {uploadUrl}` every few
   seconds until `state` is `complete`. it then carries `audioUrl`, and for
   converted files a `rendition` with the mp3's `duration`.
6. **put the original on the PDS** if it is 100 MB or less: send the same file
   you gave storage to `com.atproto.repo.uploadBlob`, with its own content type
   (`audio/flac` for a flac), and keep the `blob` it answers with. don't skip
   this. without it plyr.fm holds the only copy, and warns the user that their
   audio isn't on their PDS. go on without the blob only when the file is over
   100 MB or the PDS refuses it as too large.
7. **write the track** at the record key you picked: `title`, `artist`,
   `createdAt`, `audioUrl` from step 5, `audioBlob` from step 6,
   `downloadPolicy: "open"`, and `fileType` (`mp3` for a converted file, even
   though `audioBlob` is the original). storage won't serve the audio of a
   record that leaves out `downloadPolicy`.
8. **publish.** `POST {uploadUrl}/activate`. the track goes live once plyr.fm
   has seen the record.

an upload that stops before every part is in is dropped after a day, and a
finished one that is never published after a week. `GET {uploadUrl}`
says which parts arrived, so an upload that stops partway can carry on from
there.

uploads through storage are public with downloads on. a track with a
`visibility` other than `public` or `unlisted`, or any permissioned-space
field, is refused.
