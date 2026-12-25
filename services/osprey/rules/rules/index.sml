Import(rules=['models/track.sml'])

# Audio in plyr.fm's own store is scanned however the record got there: an
# upload, or a record written straight to its PDS, whose blob is copied (and
# checked against its CID) before it plays; AudioUrl is then that copy.
InStore = AudioHost == 'plyr-next-audio.n8-3e9.workers.dev'

# Audio anywhere else is scanned where it is, once, when the worker first meets
# the track or an edit points the track at other audio. Tracks it knows come
# round again whenever they're indexed again, and the first plyr.fm scanned its
# own uploads, so an old one in its store isn't paid for here. With a copy on
# its way, the track comes round again when the copy lands.
FromFirstPlyr = AudioHost == 'audio.plyr.fm' or AudioHost == 'api.plyr.fm'
NewElsewhere = AudioHost != '' and (RecentUploads > 0 or Held or ((FirstSeen or AudioChanged) and not FromFirstPlyr)) and not AwaitingCopy

Require(rule='rules/copyright.sml', require_if=ActionName == 'track' and (InStore or NewElsewhere) and not ScannedBefore)

# Every new track counts toward its account's uploads for the day, whoever
# holds the audio; a track coming back from a scan hold was counted already.
Require(rule='rules/volume.sml', require_if=ActionName == 'track' and not Held)

# Every cover next shows is checked against plyr's image policy, from an upload
# or a record written straight to a PDS; prod's bucket holds only covers prod
# already checked when they were uploaded to it, so those have no CoverUrl.
HasCover = ResolveOptional(optional_value=CoverUrl, default_value='') != ''

Require(rule='rules/cover.sml', require_if=ActionName == 'cover' and HasCover and not ScannedBefore)
