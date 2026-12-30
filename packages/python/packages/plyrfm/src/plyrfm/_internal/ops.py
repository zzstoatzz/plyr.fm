"""every SDK operation, once. see core.py for how these run."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from plyrfm._internal.core import NSID, Core, NotFound, Op, PlyrError
from plyrfm._internal.ids import new_tid, parse_ref, split_uri
from plyrfm._internal.images import read_picture
from plyrfm._internal.storage import MAX_BYTES as MAX_STORED_BYTES
from plyrfm._internal.storage import StoredUpload, flac_seconds
from plyrfm._internal.types import (
    Artist,
    Page,
    Playback,
    SearchHit,
    Session,
    Tag,
    Track,
    Written,
)

TRACK = f"{NSID}.track"
LIKE = f"{NSID}.like"
LIST = f"{NSID}.list"
PROFILE = f"{NSID}.actor.profile"

# what plyr.fm plays straight from your PDS
AUDIO_TYPES = {
    ".mp3": ("mp3", "audio/mpeg"),
    ".m4a": ("m4a", "audio/mp4"),
    ".aac": ("aac", "audio/aac"),
    ".wav": ("wav", "audio/wav"),
}
# your PDS keeps the original and plyr.fm storage makes the mp3 people hear
STORED_TYPES = {".flac": ("flac", "audio/flac")}
IMAGE_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}
MAX_AUDIO_BYTES = 100 * 1024 * 1024
MAX_IMAGE_BYTES = 1_000_000
MAX_LIST_ITEMS = 500


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


# -- tracks ------------------------------------------------------------------


def get_track(core: Core, ref: str | int) -> Op[Track]:
    kind, value = parse_ref(ref)
    params = {"legacyId": value} if kind == "legacy" else {"uri": value}
    body = yield from core.query("getTrack", params)
    return Track.model_validate(body)


def list_tracks(
    core: Core,
    *,
    limit: int = 50,
    cursor: str | None = None,
    artist: str | None = None,
    tags: list[str] | None = None,
) -> Op[Page[Track]]:
    did = (yield from core.resolve_did(artist)) if artist else None
    body = yield from core.query(
        "listTracks",
        {"limit": limit, "cursor": cursor, "artistDid": did, "tag": tags or None},
    )
    return Page[Track].model_validate(body)


def my_tracks(core: Core, *, limit: int = 50, cursor: str | None = None) -> Op[Page[Track]]:
    session = yield from core.login()
    return (yield from list_tracks(core, limit=limit, cursor=cursor, artist=session.did))


def liked_tracks(
    core: Core,
    actor: str | None = None,
    *,
    limit: int = 50,
    cursor: str | None = None,
) -> Op[Page[Track]]:
    if actor is None:
        actor = (yield from core.login()).did
    did = yield from core.resolve_did(actor)
    body = yield from core.query("getActorLikes", {"actor": did, "limit": limit, "cursor": cursor})
    return Page[Track].model_validate(body)


def top_tracks(core: Core, *, period: str = "week", limit: int = 10) -> Op[list[Track]]:
    """the most liked tracks over a period: day, week, month or all_time."""
    body = yield from core.query("getTrackChart", {"period": period, "limit": limit})
    return [Track.model_validate(entry["track"]) for entry in body.get("data", [])]


def search(
    core: Core, q: str, *, limit: int = 20, types: list[str] | None = None
) -> Op[list[SearchHit]]:
    body = yield from core.query(
        "search", {"q": q, "limit": limit, "types": ",".join(types) if types else None}
    )
    return [SearchHit.model_validate(hit) for hit in body.get("data", [])]


def playback(core: Core, ref: str | int) -> Op[Playback]:
    track = yield from get_track(core, ref)
    body = yield from core.query("getPlayback", {"uri": track.uri})
    return Playback.model_validate(body)


def download(core: Core, ref: str | int, dest: Path | None = None) -> Op[Path]:
    """save a track's audio, when its artist allows downloads."""
    track = yield from get_track(core, ref)
    if not track.downloadable:
        msg = f"{track.title!r}: the artist doesn't allow downloads of this track"
        raise PermissionError(msg)
    body = yield from core.query("getPlayback", {"uri": track.uri})
    play = Playback.model_validate(body)
    status = play.availability.status
    if status == "preparing":
        msg = f"{track.title!r} is still being prepared. try again in a minute."
        raise RuntimeError(msg)
    if status != "available" or not play.availability.delivery:
        msg = f"{track.title!r} isn't available ({status})"
        raise RuntimeError(msg)
    delivery = play.availability.delivery
    response = yield from core.fetch(delivery.url)
    mime = (delivery.media_type or response.headers.get("content-type", "")).split(";")[0]
    ext = {"audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/aac": ".aac", "audio/wav": ".wav"}
    suffix = ext.get(mime, Path(delivery.url.split("?")[0]).suffix or ".audio")
    safe = "".join(c if c.isalnum() or c in " -_." else "_" for c in track.title).strip()
    path = dest or Path(f"{safe or track.id}{suffix}")
    if path.is_dir():
        path = path / f"{safe or track.id}{suffix}"
    path.write_bytes(response.content)
    return path


def _upload_blob(core: Core, path: Path, mime: str, limit: int) -> Op[dict[str, Any]]:
    data = path.read_bytes()
    if len(data) > limit:
        msg = f"{path.name} is {len(data):,} bytes; the limit is {limit:,}"
        raise ValueError(msg)
    if mime.startswith("image/"):
        data = read_picture(data, path.name)
    body = yield from core.repo(
        "POST", "com.atproto.repo.uploadBlob", content=data, content_type=mime
    )
    return body["blob"]


def _await(core: Core, uri: str, cid: str | None) -> Op[Written]:
    try:
        body = yield from core.query("awaitRecord", {"uri": uri, "cid": cid, "timeoutMs": 10_000})
    except PlyrError:
        return Written(uri=uri, cid=cid, status="pending")
    return Written(
        uri=uri,
        cid=cid,
        status=body.get("status", "pending"),
        reason=body.get("reason"),
    )


def upload(
    core: Core,
    file: str | Path,
    title: str,
    *,
    album: str | None = None,
    description: str | None = None,
    tags: list[str] | None = None,
    image: str | Path | None = None,
    artist: str | None = None,
) -> Op[Written]:
    """publish a track: audio and cover go to your PDS, then the record.

    a FLAC also goes to plyr.fm storage, which makes the mp3 people hear.
    """
    path = Path(file)
    suffix = path.suffix.lower()
    stored = suffix in STORED_TYPES
    kind = STORED_TYPES.get(suffix) or AUDIO_TYPES.get(suffix)
    if not kind:
        allowed = ", ".join(sorted({*AUDIO_TYPES, *STORED_TYPES}))
        msg = f"{path.name}: plyr.fm takes {allowed} from the SDK; convert it first"
        raise ValueError(msg)
    if not title.strip():
        raise ValueError("a track needs a title")
    size, seconds = path.stat().st_size, 0.0
    if stored:
        if size > MAX_STORED_BYTES:
            raise ValueError(f"{path.name} is {size:,} bytes; the limit is {MAX_STORED_BYTES:,}")
        with path.open("rb") as f:
            try:
                seconds = flac_seconds(f.read(64))
            except ValueError as e:
                raise ValueError(f"{path.name}: {e}") from None
    session = yield from core.login()
    if artist is None:
        try:
            profile = yield from core.query("getArtist", {"actor": session.did})
            artist = profile.get("display_name") or session.handle
        except NotFound:
            artist = session.handle
    record: dict[str, Any] = {
        "$type": TRACK,
        "title": title.strip(),
        "artist": artist,
        "fileType": kind[0],
        "createdAt": _now(),
    }
    if album:
        record["album"] = album.strip()
    if description:
        record["description"] = description.strip()
    if tags:
        record["tags"] = [t.strip() for t in tags if t.strip()]
    if image:
        img = Path(image)
        mime = IMAGE_TYPES.get(img.suffix.lower())
        if not mime:
            msg = f"{img.name}: covers can be {', '.join(sorted(IMAGE_TYPES))}"
            raise ValueError(msg)
        record["imageBlob"] = yield from _upload_blob(core, img, mime, MAX_IMAGE_BYTES)
    if stored:
        return (yield from _upload_stored(core, path, kind, size, seconds, record))
    record["audioBlob"] = yield from _upload_blob(core, path, kind[1], MAX_AUDIO_BYTES)
    created = yield from core.repo(
        "POST",
        "com.atproto.repo.createRecord",
        json={"repo": session.did, "collection": TRACK, "record": record},
    )
    return (yield from _await(core, created["uri"], created.get("cid")))


def _original(core: Core, path: Path, mime: str, size: int) -> Op[dict[str, Any] | None]:
    """the file as a blob on your PDS, or None when it is too big for one."""
    if size > MAX_AUDIO_BYTES:
        return None
    try:
        return (yield from _upload_blob(core, path, mime, MAX_AUDIO_BYTES))
    except PlyrError as e:
        # some PDSes take less than plyr.fm's records allow
        if e.status == 413 or "toolarge" in e.error.lower():
            return None
        raise


def _upload_stored(
    core: Core, path: Path, kind: tuple[str, str], size: int, seconds: float, record: dict[str, Any]
) -> Op[Written]:
    """publish audio that needs an mp3 copy: the original on your PDS, both at plyr.fm."""
    original = yield from _original(core, path, kind[1], size)
    rkey = new_tid()
    stored = StoredUpload(
        core=core,
        path=path,
        uri=f"at://{core.did}/{TRACK}/{rkey}",
        content_type=kind[1],
        file_type=kind[0],
        seconds=seconds,
        size=size,
    )
    try:
        audio_url, duration = yield from stored.send()
    except (httpx.HTTPError, PlyrError, RuntimeError):
        yield from stored.cancel()
        raise
    # storage serves the audio only while the record says, in so many words, that it's open
    record |= {"audioUrl": audio_url, "fileType": "mp3", "downloadPolicy": "open"}
    if duration:
        record["duration"] = duration
    if original:
        record["audioBlob"] = original
    created = yield from core.repo(
        "POST",
        "com.atproto.repo.createRecord",
        json={"repo": core.did, "collection": TRACK, "rkey": rkey, "record": record},
    )
    yield from stored.activate()
    return (yield from _await(core, created["uri"], created.get("cid")))


def _own_record(core: Core, uri: str, collection: str) -> Op[tuple[str, dict[str, Any], str]]:
    session = yield from core.login()
    repo, coll, rkey = split_uri(uri)
    if coll != collection:
        msg = f"{uri} is not a {collection} record"
        raise ValueError(msg)
    if repo != session.did:
        msg = "that isn't yours to change"
        raise PermissionError(msg)
    body = yield from core.repo(
        "GET",
        "com.atproto.repo.getRecord",
        params={"repo": repo, "collection": coll, "rkey": rkey},
    )
    return rkey, body["value"], body["cid"]


def _put(
    core: Core, collection: str, rkey: str, record: dict[str, Any], swap: str | None
) -> Op[Written]:
    body: dict[str, Any] = {
        "repo": core.did,
        "collection": collection,
        "rkey": rkey,
        "record": record,
    }
    if swap:
        body["swapRecord"] = swap
    put = yield from core.repo("POST", "com.atproto.repo.putRecord", json=body)
    return (yield from _await(core, put["uri"], put.get("cid")))


def update_track(
    core: Core,
    ref: str | int,
    *,
    title: str | None = None,
    album: str | None = None,
    description: str | None = None,
    tags: list[str] | None = None,
) -> Op[Written]:
    """change your track's details. pass "" to clear album or description."""
    track = yield from get_track(core, ref)
    rkey, record, cid = yield from _own_record(core, track.uri, TRACK)
    if title is not None:
        if not title.strip():
            raise ValueError("a track needs a title")
        record["title"] = title.strip()
    for key, value in (("album", album), ("description", description)):
        if value is None:
            continue
        if value.strip():
            record[key] = value.strip()
        else:
            record.pop(key, None)
    if tags is not None:
        clean = [t.strip() for t in tags if t.strip()]
        if clean:
            record["tags"] = clean
        else:
            record.pop("tags", None)
    return (yield from _put(core, TRACK, rkey, record, cid))


def delete_record(core: Core, uri: str, collection: str) -> Op[None]:
    session = yield from core.login()
    repo, coll, rkey = split_uri(uri)
    if coll != collection or repo != session.did:
        msg = "that isn't yours to delete"
        raise PermissionError(msg)
    yield from core.repo(
        "POST",
        "com.atproto.repo.deleteRecord",
        json={"repo": repo, "collection": coll, "rkey": rkey},
    )


def delete_track(core: Core, ref: str | int) -> Op[None]:
    track = yield from get_track(core, ref)
    yield from delete_record(core, track.uri, TRACK)


def _my_likes(core: Core, subject: str) -> Op[list[str]]:
    """rkeys of your like records for one track."""
    found: list[str] = []
    cursor: str | None = None
    while True:
        params: dict[str, Any] = {"repo": core.did, "collection": LIKE, "limit": 100}
        if cursor:
            params["cursor"] = cursor
        page = yield from core.repo("GET", "com.atproto.repo.listRecords", params=params)
        for rec in page.get("records", []):
            if rec.get("value", {}).get("subject", {}).get("uri") == subject:
                found.append(split_uri(rec["uri"])[2])
        cursor = page.get("cursor")
        if not cursor or not page.get("records"):
            return found


def like(core: Core, ref: str | int) -> Op[None]:
    track = yield from get_track(core, ref)
    yield from core.login()
    if (yield from _my_likes(core, track.uri)):
        return
    yield from core.repo(
        "POST",
        "com.atproto.repo.createRecord",
        json={
            "repo": core.did,
            "collection": LIKE,
            "record": {
                "$type": LIKE,
                "subject": {"uri": track.uri, "cid": track.record.cid},
                "createdAt": _now(),
            },
        },
    )


def unlike(core: Core, ref: str | int) -> Op[None]:
    track = yield from get_track(core, ref)
    yield from core.login()
    for rkey in (yield from _my_likes(core, track.uri)):
        yield from core.repo(
            "POST",
            "com.atproto.repo.deleteRecord",
            json={"repo": core.did, "collection": LIKE, "rkey": rkey},
        )


# -- tags, artists, you ------------------------------------------------------


def list_tags(core: Core, *, limit: int = 20, cursor: str | None = None) -> Op[Page[Tag]]:
    body = yield from core.query("getTags", {"limit": limit, "cursor": cursor})
    return Page[Tag].model_validate(body)


def get_artist(core: Core, actor: str) -> Op[Artist]:
    body = yield from core.query("getArtist", {"actor": actor.removeprefix("@")})
    return Artist.model_validate(body)


def me(core: Core) -> Op[Session]:
    return (yield from core.login())


def update_bio(core: Core, bio: str) -> Op[None]:
    """set the bio on your plyr.fm profile ("" clears it)."""
    session = yield from core.login()
    try:
        current = yield from core.repo(
            "GET",
            "com.atproto.repo.getRecord",
            params={"repo": session.did, "collection": PROFILE, "rkey": "self"},
        )
        record, cid = dict(current["value"]), current.get("cid")
    except NotFound:
        record, cid = {"$type": PROFILE, "createdAt": _now()}, None
    record["$type"] = PROFILE
    if bio.strip():
        record["bio"] = bio.strip()
    else:
        record.pop("bio", None)
    record["updatedAt"] = _now()
    body: dict[str, Any] = {
        "repo": session.did,
        "collection": PROFILE,
        "rkey": "self",
        "record": record,
    }
    if cid:
        body["swapRecord"] = cid
    yield from core.repo("POST", "com.atproto.repo.putRecord", json=body)
