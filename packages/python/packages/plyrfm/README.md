# plyrfm

python SDK and CLI for [plyr.fm](https://plyr.fm).

```bash
uvx plyrfm tracks list
uvx plyrfm search ambient
uvx plyrfm tracks get https://plyr.fm/track/trk_...
```

```python
from plyrfm import PlyrClient

plyr = PlyrClient()
for track in plyr.tracks.list(limit=5):
    print(track.title, "by", track.artist_name, track.url)
```

`AsyncPlyrClient` has the same surface, awaited.

## reading

no account needed: tracks (newest, by artist, by tag, most liked), search,
artists, albums, playlists, anyone's likes, and downloads where the artist
allows them.

a track can be named by its plyr.fm id (`trk_...`), its plyr.fm link, its AT
URI, or the number from an old plyr.fm link.

## public writes

writes go straight to your own PDS; plyr.fm picks them up from the network
within seconds. make an app password in your PDS's settings, then:

```bash
export PLYR_HANDLE="you.example.com"
export PLYR_APP_PASSWORD="xxxx-xxxx-xxxx-xxxx"

plyrfm me
plyrfm tracks upload song.mp3 "title" --album "album" -t ambient --image cover.jpg
plyrfm tracks update trk_... --title "new title" --tags ambient,drone
plyrfm tracks delete trk_...
plyrfm tracks like trk_...
plyrfm playlists create "night drive" trk_... trk_...
plyrfm playlists add-track pls_... trk_...
plyrfm artists bio "hi"
```

```python
plyr = PlyrClient()  # reads PLYR_HANDLE / PLYR_APP_PASSWORD
written = plyr.tracks.upload("song.mp3", "title", tags=["ambient"])
print(written.status, written.url)  # indexed https://plyr.fm/track/trk_...
```

- public uploads accept mp3, m4a, aac and wav up to 100 MiB, and flac up to
  1.5 GiB.
- a flac goes to your PDS as it is, and plyr.fm makes the mp3 people hear, so
  the upload waits for that. past 100 MiB, or your PDS's own limit, plyr.fm
  keeps the only copy of the original. accept plyr.fm's terms on plyr.fm once
  first.
- if your PDS can't be found from your handle, set `PLYR_PDS_URL`.
- you can only change your own tracks and playlists. albums are edited on
  plyr.fm.

## private tracks

Set `PLYR_HANDLE` and use the browser on the machine running the CLI.
Each invocation opens a new OAuth session. App passwords cannot access Spaces.

```bash
plyrfm tracks my --private
plyrfm tracks upload song.wav "demo" --private
```

For a batch, use a single session. Omit `write=True` for read-only access.
The SDK checks the private media policy and rejects any additional members.

```python
from plyrfm import PlyrClient, new_upload_key

with PlyrClient.authorize("you.example.com", write=True) as client:
    cursor = None
    while True:
        page = client.tracks.private(cursor=cursor)
        for track in page:
            print(track.title, track.duration_seconds, track.audio_cid)
        cursor = page.next_cursor
        if cursor is None:
            break

    key = new_upload_key()
    # Save this key with your input before sending to recover from a lost reply.
    saved = client.tracks.upload("demo.wav", "demo", private=True, upload_key=key)
    print(saved.uri)
```

Reuse the key with identical files and metadata when retrying. The CLI prints
it before writing and accepts `--private --upload-key KEY`. A different record
at that key raises `InvalidSpace`. A private write has status `private` and no
public URL. Existing public copies stay public.

`async with AsyncPlyrClient.authorize(handle, write=True, max_uploads=2)`
supports concurrent tasks. Await each call. The limit covers file reads, hashing,
and HTTP writes. An application managing its own AT Protocol OAuth client
can pass `oauth=session` to the corresponding sync or async constructor.
See the [protocol and test vector](https://tangled.org/plyr.fm/plyr.fm/tree/main/packages/python/protocol).
