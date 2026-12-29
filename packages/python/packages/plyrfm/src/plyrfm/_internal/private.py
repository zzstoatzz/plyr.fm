"""Private records never pass through the appview, even during recovery."""

from __future__ import annotations

import base64
import hashlib
import secrets
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from plyrfm._internal.core import Op, PlyrError
from plyrfm._internal.images import read_picture
from plyrfm._internal.ops import AUDIO_TYPES, IMAGE_TYPES, MAX_AUDIO_BYTES, TRACK
from plyrfm._internal.spaces import InvalidSpace, Space
from plyrfm._internal.types import Page, Written

_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz"


_clock_lock = threading.Lock()
_last_tick = 0


def new_upload_key() -> str:
    """Allocate a TID. Persist it before uploading to resume after interruption."""
    global _last_tick
    with _clock_lock:
        _last_tick = max(_last_tick + 1, time.time_ns() // 1000)
        value = (_last_tick << 10) | secrets.randbits(10)
    return "".join(_ALPHABET[(value >> shift) & 31] for shift in range(60, -1, -5))


def _created(key: str) -> str:
    if len(key) != 13 or key[0] not in _ALPHABET[:16] or any(c not in _ALPHABET for c in key):
        raise ValueError("use new_upload_key() for private uploads")
    micros = sum(_ALPHABET.index(c) << (5 * i) for i, c in enumerate(reversed(key))) >> 10
    return (
        datetime.fromtimestamp((micros // 1000) / 1000, UTC)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


class UploadUnconfirmed(PlyrError):
    """A private create may have committed. Retry with the same key and files."""

    def __init__(self, key: str) -> None:
        self.upload_key = key
        super().__init__(
            0, "UploadUnconfirmed", f"could not confirm private upload. retry with upload key {key}"
        )


class PrivateTrack(BaseModel):
    """Owner-only identity and metadata. There is no public track URL."""

    model_config = ConfigDict(strict=True, frozen=True)
    uri: str
    cid: str = Field(min_length=1)
    title: str
    artist: str
    created_at: str
    duration_seconds: int | None = Field(default=None, ge=0)
    audio_cid: str = Field(min_length=1)


def _track(space: Space, row: dict[str, Any]) -> PrivateTrack:
    try:
        value = row["value"]
        if row["collection"] != TRACK or value["$type"] != TRACK:
            raise InvalidSpace("unexpected private collection")
        uri = space.uri(row["rkey"])
        if row.get("repo", space.owner) != space.owner or row.get(
            "uri", space.uri(row["rkey"], wire=True)
        ) != space.uri(row["rkey"], wire=True):
            raise InvalidSpace("unexpected private record owner")
        return PrivateTrack(
            uri=uri,
            cid=row["cid"],
            title=value["title"],
            artist=value["artist"],
            created_at=value["createdAt"],
            duration_seconds=value.get("duration"),
            audio_cid=value["audioBlob"]["ref"]["$link"],
        )
    except (KeyError, TypeError, ValidationError) as exc:
        raise InvalidSpace("malformed private track") from exc


def listing(space: Space, limit: int, cursor: str | None) -> Op[Page[PrivateTrack]]:
    if not 1 <= limit <= 100:
        raise ValueError("limit must be between 1 and 100")
    if not (yield from space.verify()):
        return Page[PrivateTrack]()
    params: dict[str, Any] = {**space.repo, "limit": limit}
    if cursor is not None:
        params["cursor"] = cursor
    result = yield from space.xrpc("space.listRecords", query=params)
    rows, after = result.get("records"), result.get("cursor")
    if not isinstance(rows, list) or (
        after is not None and (not isinstance(after, str) or not after or after == cursor)
    ):
        raise InvalidSpace("malformed private page")
    return Page[PrivateTrack](
        data=[_track(space, row) for row in rows], next_cursor=after, has_more=after is not None
    )


@dataclass(frozen=True)
class Media:
    data: bytes
    mime: str
    cid: str

    @classmethod
    def read(cls, path: Path, mime: str, limit: int) -> Media:
        with path.open("rb") as stream:
            data = stream.read(limit + 1)
        if not data or len(data) > limit:
            raise ValueError(f"{path.name} must contain 1 to {limit:,} bytes")
        if mime.startswith("image/"):
            data = read_picture(data, path.name)
        raw = bytes.fromhex("01551220") + hashlib.sha256(data).digest()
        cid = "b" + base64.b32encode(raw).decode().lower().rstrip("=")
        return cls(data, mime, cid)

    def upload(self, space: Space) -> Op[dict[str, Any]]:
        result = yield from space.xrpc("repo.uploadBlob", data=self.data, mime=self.mime)
        blob = result.get("blob")
        if (
            not isinstance(blob, dict)
            or blob.get("$type") != "blob"
            or blob.get("size") != len(self.data)
            or not isinstance(blob.get("ref"), dict)
            or blob["ref"].get("$link") != self.cid
            or (
                blob.get("mimeType") != self.mime
                and not (self.mime == "audio/mp4" and blob.get("mimeType") == "audio/x-m4a")
            )
        ):
            raise InvalidSpace("the PDS did not confirm the blob")
        return blob


@dataclass(frozen=True)
class Upload:
    key: str
    metadata: dict[str, Any]
    audio: Media
    cover: Media | None

    @classmethod
    def prepare(
        cls,
        file: str | Path,
        title: str,
        *,
        artist: str,
        album: str | None,
        description: str | None,
        tags: list[str] | None,
        image: str | Path | None,
        duration: int | None,
        key: str | None,
    ) -> Upload:
        key = new_upload_key() if key is None else key
        path = Path(file)
        kind = AUDIO_TYPES.get(path.suffix.lower())
        if not kind or not title.strip() or not artist.strip():
            raise ValueError("provide a title, artist and mp3, wav, m4a or aac file")
        fields = {
            "title": title.strip(),
            "artist": artist.strip(),
            "description": (description or "").strip(),
        }
        if album:
            fields["album"] = album.strip()
        for field, value in fields.items():
            if len(value.encode()) > (5000 if field == "description" else 256):
                raise ValueError(f"{field} is too long")
        labels = list(dict.fromkeys(" ".join(t.lower().split()).strip(" -") for t in tags or []))
        labels = [t for t in labels if t]
        if len(labels) > 20 or any(len(t.encode()) > 50 or "\0" in t for t in labels):
            raise ValueError("use up to 20 tags of at most 50 bytes each without NUL")
        metadata: dict[str, Any] = {
            "$type": TRACK,
            **fields,
            "fileType": kind[0],
            "tags": labels,
            "createdAt": _created(key),
        }
        if duration is not None:
            if type(duration) is not int or duration < 0:
                raise ValueError("duration must be whole seconds")
            metadata["duration"] = duration
        cover = None
        if image:
            img = Path(image)
            mime = IMAGE_TYPES.get(img.suffix.lower())
            if not mime:
                raise ValueError("use a jpeg, png or webp cover")
            cover = Media.read(img, mime, 10_000_000)
        return cls(key, metadata, Media.read(path, kind[1], MAX_AUDIO_BYTES), cover)

    def write(self, space: Space) -> Op[Written]:
        yield from space.verify(create=True)
        record = {**self.metadata, "audioBlob": (yield from self.audio.upload(space))}
        if self.cover:
            record["imageBlob"] = yield from self.cover.upload(space)
        if not (yield from space.verify()):
            raise InvalidSpace("private space disappeared during upload")
        params = {**space.repo, "rkey": self.key}
        expected = space.uri(self.key, wire=True)

        def confirmed(result: dict[str, Any]) -> Written:
            if (
                result.get("uri") != expected
                or not isinstance(result.get("cid"), str)
                or not result["cid"]
            ):
                raise InvalidSpace("could not verify private record identity")
            return Written(uri=space.uri(self.key), cid=result["cid"], status="private")

        try:
            return confirmed(
                (yield from space.xrpc("space.createRecord", body={**params, "record": record}))
            )
        except (httpx.TransportError, PlyrError) as exc:
            if (
                isinstance(exc, PlyrError)
                and exc.status < 500
                and exc.error not in ("RecordAlreadyExists", "InvalidSpace")
            ):
                raise
        try:
            result = yield from space.xrpc("space.getRecord", query=params)
            written = confirmed(result)
            if not isinstance(result.get("value"), dict):
                raise InvalidSpace("missing record value")
        except (httpx.HTTPError, PlyrError) as exc:
            raise UploadUnconfirmed(self.key) from exc
        if result["value"] != record:
            raise InvalidSpace("record key conflict. existing private track left unchanged")
        return written
