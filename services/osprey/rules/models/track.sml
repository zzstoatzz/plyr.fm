ActionName = GetActionName()

Owner: Entity[str] = EntityJson(type='Account', path='$.did')

OwnerDid: str = JsonData(path='$.did', coerce_type=True)

Track: Entity[str] = EntityJson(type='Track', path='$.uri')

OwnerHandle: str = JsonData(path='$.handle', coerce_type=True)

OwnerName: str = JsonData(path='$.display_name', coerce_type=True)

# the artist the track credits; covers aren't tracks, so it's optional
CreditedArtist: Optional[str] = JsonData(path='$.artist_name', required=False)
ArtistName: str = ResolveOptional(optional_value=CreditedArtist, default_value='')

AudioUrl: Optional[str] = JsonData(path='$.audio_url', required=False)

AudioHost: str = UrlHost(url=ResolveOptional(optional_value=AudioUrl, default_value=''))

# the rest are a `track` action's only

# the track's length in seconds as the record claims it (else as next measured it); 0 unknown.
# never trusted for what a scan hears: fingerprint.ScanPlan measures the file
KnownDuration: Optional[int] = JsonData(path='$.duration_seconds', required=False)
DurationSeconds: int = ResolveOptional(optional_value=KnownDuration, default_value=0)

# the uploader's new tracks in the day up to and including this one, counted
# once per record when the worker first sees it (store.weigh_upload); 0 when
# this track isn't a new upload (seen before, or a record made long before
# next met it: a backfill, a reprojection)
UploadsInDay: Optional[int] = JsonData(path='$.recent_uploads', required=False)
RecentUploads: int = ResolveOptional(optional_value=UploadsInDay, default_value=0)

# the highest volume step (20, 100, 500) already flagged on the account in the day
StepFlagged: Optional[int] = JsonData(path='$.volume_step', required=False)
VolumeStep: int = ResolveOptional(optional_value=StepFlagged, default_value=0)

# the worker's first time meeting this track, by its own memory (plyr_moderation.uploads)
MetFirst: Optional[bool] = JsonData(path='$.first_seen', required=False)
FirstSeen: bool = ResolveOptional(optional_value=MetFirst, default_value=False)

# a track the worker knows, whose audio isn't the one it last settled (an edit swapped it)
AudioSwapped: Optional[bool] = JsonData(path='$.audio_changed', required=False)
AudioChanged: bool = ResolveOptional(optional_value=AudioSwapped, default_value=False)

# this track was held for scan budget and has come round again to try
HeldBefore: Optional[bool] = JsonData(path='$.held', required=False)
Held: bool = ResolveOptional(optional_value=HeldBefore, default_value=False)

# the record's blob is still to be copied into plyr.fm's store, so AudioUrl isn't
# what will play
CopyPending: Optional[bool] = JsonData(path='$.awaiting_copy', required=False)
AwaitingCopy: bool = ResolveOptional(optional_value=CopyPending, default_value=False)

# where next shows the record's cover (a `cover` action), if it's next's to scan
CoverUrl: Optional[str] = JsonData(path='$.cover_url', required=False)

# this audio (or cover) was scanned when an earlier version of the record came by
ScannedBefore: bool = JsonData(path='$.scanned_before', coerce_type=True)
