"""plyrfm - python sdk for plyr.fm."""

from __future__ import annotations

import importlib.metadata

from plyrfm._internal.private import PrivateTrack, UploadUnconfirmed, new_upload_key
from plyrfm._internal.spaces import InvalidSpace
from plyrfm._internal.config import Settings
from plyrfm._internal.core import AuthRequired, NotFound, PlyrError
from plyrfm._internal.ids import id_from_uri, uri_from_id
from plyrfm._internal.types import (
    Artist,
    Collection,
    CollectionWithTracks,
    Page,
    Playback,
    SearchHit,
    Session,
    Tag,
    Track,
    Written,
)
from plyrfm.client import AsyncPlyrClient, PlyrClient

try:
    __version__ = importlib.metadata.version("plyrfm")
except importlib.metadata.PackageNotFoundError:
    __version__ = "0.0.0"

__all__ = [
    "Artist",
    "AsyncPlyrClient",
    "AuthRequired",
    "Collection",
    "CollectionWithTracks",
    "InvalidSpace",
    "NotFound",
    "Page",
    "Playback",
    "PlyrClient",
    "PlyrError",
    "PrivateTrack",
    "SearchHit",
    "Session",
    "Settings",
    "Tag",
    "Track",
    "UploadUnconfirmed",
    "Written",
    "__version__",
    "id_from_uri",
    "new_upload_key",
    "uri_from_id",
]
