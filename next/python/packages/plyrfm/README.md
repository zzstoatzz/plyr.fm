# plyrfm

python SDK and CLI for [plyr.fm](https://plyr.fm).

```bash
uvx plyrfm tracks list
uvx plyrfm search "field recordings"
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

## writing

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

- uploads are public. mp3, m4a, aac and wav, up to 100 MB; convert anything
  else first. to choose who can listen, or to sell, use plyr.fm.
- if your PDS can't be found from your handle, set `PLYR_PDS_URL`.
- you can only change your own tracks and playlists. albums are edited on
  plyr.fm.

## what changed in 0.1

plyr.fm's old API is gone, and so are developer tokens (`PLYR_TOKEN`).
ids are strings now (`trk_...`), revisions and protected storage are gone,
and writes need your handle and an app password.
