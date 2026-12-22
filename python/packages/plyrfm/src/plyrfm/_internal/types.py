"""what the plyr.fm appview returns, as pydantic models.

the appview's JSON is not frozen yet, so every model keeps fields it doesn't
know about (extra="allow") and most fields are optional.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Generic, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field

T = TypeVar("T")

WEB_URL = "https://plyr.fm"


class _Model(BaseModel):
    model_config = ConfigDict(extra="allow")


class RecordRef(_Model):
    uri: str
    cid: str | None = None
    collection: str | None = None
    rkey: str | None = None
    revision: str | None = None


class Profile(_Model):
    handle: str = ""
    display_name: str = ""
    avatar_url: str | None = None
    bio: str | None = None


class TrackArtist(_Model):
    did: str
    profile: Profile | None = None


class Feature(_Model):
    did: str
    handle: str = ""
    display_name: str = ""


class TrackMetadata(_Model):
    title: str
    artist_name: str | None = None
    description: str | None = None
    album: str | None = None
    duration_seconds: float | None = None
    created_at: str | None = None
    tags: list[str] | None = None
    features: list[Feature] | None = None


class Artwork(_Model):
    url: str


class Media(_Model):
    artwork: Artwork | None = None


class Gate(_Model):
    type: str


class Access(_Model):
    visibility: str = "public"
    download_policy: str | None = None
    gate: Gate | None = None
    space_uri: str | None = None


class Metrics(_Model):
    play_count: int = 0
    like_count: int = 0


class Track(_Model):
    """a track as the appview serves it."""

    id: str
    legacy_id: int | None = None
    record: RecordRef
    metadata: TrackMetadata
    artist: TrackArtist
    media: Media = Field(default_factory=Media)
    access: Access = Field(default_factory=Access)
    metrics: Metrics = Field(default_factory=Metrics)

    @property
    def uri(self) -> str:
        return self.record.uri

    @property
    def title(self) -> str:
        return self.metadata.title

    @property
    def artist_name(self) -> str:
        """the account's name today; the record's saved copy only when it has none."""
        profile = self.artist.profile
        name = profile.display_name.strip() if profile else ""
        handle = profile.handle if profile else ""
        if name and name.lower() != handle.lower() and name != self.artist.did:
            return name
        return self.metadata.artist_name or handle or self.artist.did

    @property
    def handle(self) -> str:
        return self.artist.profile.handle if self.artist.profile else ""

    @property
    def tags(self) -> list[str]:
        return self.metadata.tags or []

    @property
    def url(self) -> str:
        """the track's page on plyr.fm."""
        return f"{WEB_URL}/track/{self.id}"

    @property
    def downloadable(self) -> bool:
        """whether the artist lets anyone download this track's audio."""
        a = self.access
        return (
            a.visibility in ("public", "unlisted")
            and a.gate is None
            and not a.space_uri
            and a.download_policy in ("open", "ask")
        )


class Artist(_Model):
    did: str
    handle: str
    display_name: str = ""
    bio: str | None = None
    avatar_url: str | None = None
    support_url: str | None = None

    @property
    def url(self) -> str:
        return f"{WEB_URL}/u/{self.handle or self.did}"


class ListOwner(_Model):
    did: str
    profile: Profile | None = None


class ListMetadata(_Model):
    name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class ListMetrics(_Model):
    member_count: int = 0
    available_count: int = 0
    total_plays: int = 0


class Collection(_Model):
    """an album or a playlist (both are fm.plyr.list records)."""

    object: Literal["album", "playlist"] | str
    id: str
    record: RecordRef
    metadata: ListMetadata
    owner: ListOwner
    media: Media | None = None
    metrics: ListMetrics = Field(default_factory=ListMetrics)

    @property
    def uri(self) -> str:
        return self.record.uri

    @property
    def name(self) -> str:
        return self.metadata.name or ""

    @property
    def url(self) -> str:
        kind = "album" if self.object == "album" else "playlist"
        return f"{WEB_URL}/{kind}/{self.id}"


class Member(_Model):
    position: int
    subject: RecordRef
    availability: str = "available"
    track: Track | None = None


class CollectionWithTracks(Collection):
    members: list[Member] = Field(default_factory=list)

    @property
    def tracks(self) -> list[Track]:
        return [m.track for m in self.members if m.track is not None]


class Tag(_Model):
    name: str
    track_count: int = 0
    total_plays: int = 0


class SearchOwner(_Model):
    did: str
    handle: str = ""
    display_name: str = ""


class SearchHit(_Model):
    type: Literal["track", "artist", "album", "playlist"] | str
    id: str
    title: str
    record: RecordRef | None = None
    owner: SearchOwner | None = None
    image_url: str | None = None

    @property
    def url(self) -> str:
        if self.type == "artist":
            handle = self.owner.handle if self.owner else ""
            return f"{WEB_URL}/u/{handle or self.id}"
        return f"{WEB_URL}/{self.type}/{self.id}"


class Delivery(_Model):
    url: str
    media_type: str | None = None


class Availability(_Model):
    status: str
    delivery: Delivery | None = None


class Playback(_Model):
    track_id: str | None = None
    availability: Availability


class Written(_Model):
    """a record you wrote to your PDS, and whether plyr.fm has picked it up.

    status is the appview's answer after waiting briefly: indexed, pending
    (not yet; it usually is within seconds), rejected (with a reason),
    deleted or absent.
    """

    uri: str
    cid: str | None = None
    status: str
    reason: str | None = None

    @property
    def id(self) -> str:
        from plyrfm._internal.ids import id_from_uri

        return id_from_uri(self.uri)

    @property
    def url(self) -> str:
        if self.status == "private":
            raise ValueError("private tracks have no public URL")
        kind = "track" if "/fm.plyr.track/" in self.uri else "playlist"
        return f"{WEB_URL}/{kind}/{self.id}"


class Page(_Model, Generic[T]):
    """one page of results; iterate it, or pass next_cursor for the next page."""

    data: list[T] = Field(default_factory=list)
    has_more: bool = False
    next_cursor: str | None = None

    def __iter__(self) -> Iterator[T]:  # type: ignore[override]  # ty: ignore[incompatible-method-override]
        return iter(self.data)

    def __len__(self) -> int:
        return len(self.data)

    def __getitem__(self, index: int) -> T:
        return self.data[index]


class Session(_Model):
    did: str
    handle: str
    pds: str
