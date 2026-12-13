"""albums and playlists: both fm.plyr.list records. see core.py."""

from __future__ import annotations

from typing import Any

from plyrfm._internal.core import Core, Op
from plyrfm._internal.ids import parse_ref
from plyrfm._internal.ops import (
    LIST,
    MAX_LIST_ITEMS,
    _await,
    _now,
    _own_record,
    _put,
    delete_record,
    get_track,
)
from plyrfm._internal.types import Collection, CollectionWithTracks, Page, Written


def list_playlists(
    core: Core, owner: str | None = None, *, limit: int = 20, cursor: str | None = None
) -> Op[Page[Collection]]:
    did = (yield from core.resolve_did(owner)) if owner else None
    body = yield from core.query(
        "listPlaylists", {"ownerDid": did, "limit": limit, "cursor": cursor}
    )
    return Page[Collection].model_validate(body)


def my_playlists(core: Core, *, limit: int = 20, cursor: str | None = None) -> Op[Page[Collection]]:
    session = yield from core.login()
    return (yield from list_playlists(core, session.did, limit=limit, cursor=cursor))


def _list_uri(ref: str) -> str:
    kind, value = parse_ref(ref)
    if kind != "uri" or "/fm.plyr.list/" not in str(value):
        msg = f"not a plyr.fm playlist or album: {ref!r}"
        raise ValueError(msg)
    return str(value)


def get_playlist(core: Core, ref: str) -> Op[CollectionWithTracks]:
    body = yield from core.query("getPlaylist", {"uri": _list_uri(ref)})
    return CollectionWithTracks.model_validate(body)


def list_albums(
    core: Core, artist: str, *, limit: int = 20, cursor: str | None = None
) -> Op[Page[Collection]]:
    did = yield from core.resolve_did(artist)
    body = yield from core.query("listAlbums", {"artistDid": did, "limit": limit, "cursor": cursor})
    return Page[Collection].model_validate(body)


def get_album(core: Core, ref: str) -> Op[CollectionWithTracks]:
    body = yield from core.query("getAlbum", {"uri": _list_uri(ref)})
    return CollectionWithTracks.model_validate(body)


def create_playlist(core: Core, name: str, tracks: list[str | int] | None = None) -> Op[Written]:
    if not name.strip():
        raise ValueError("a playlist needs a name")
    session = yield from core.login()
    items = []
    for ref in tracks or []:
        track = yield from get_track(core, ref)
        items.append({"subject": {"uri": track.uri, "cid": track.record.cid}})
    if len(items) > MAX_LIST_ITEMS:
        msg = f"a playlist holds at most {MAX_LIST_ITEMS} tracks"
        raise ValueError(msg)
    now = _now()
    created = yield from core.repo(
        "POST",
        "com.atproto.repo.createRecord",
        json={
            "repo": session.did,
            "collection": LIST,
            "record": {
                "$type": LIST,
                "name": name.strip(),
                "listType": "playlist",
                "items": items,
                "createdAt": now,
                "updatedAt": now,
            },
        },
    )
    return (yield from _await(core, created["uri"], created.get("cid")))


def _own_playlist(core: Core, ref: str) -> Op[tuple[str, dict[str, Any], str]]:
    rkey, record, cid = yield from _own_record(core, _list_uri(ref), LIST)
    if record.get("listType") != "playlist":
        raise ValueError("that's an album, not a playlist; change albums on plyr.fm")
    return rkey, record, cid


def add_to_playlist(core: Core, ref: str, track_ref: str | int) -> Op[Written]:
    track = yield from get_track(core, track_ref)
    rkey, record, cid = yield from _own_playlist(core, ref)
    items = list(record.get("items", []))
    if any(i.get("subject", {}).get("uri") == track.uri for i in items):
        return Written(uri=f"at://{core.did}/{LIST}/{rkey}", cid=cid, status="indexed")
    if len(items) >= MAX_LIST_ITEMS:
        msg = f"a playlist holds at most {MAX_LIST_ITEMS} tracks"
        raise ValueError(msg)
    items.append({"subject": {"uri": track.uri, "cid": track.record.cid}})
    record["items"] = items
    record["updatedAt"] = _now()
    return (yield from _put(core, LIST, rkey, record, cid))


def remove_from_playlist(core: Core, ref: str, track_ref: str | int) -> Op[Written]:
    kind, value = parse_ref(track_ref)
    uri = value if kind == "uri" else (yield from get_track(core, track_ref)).uri
    rkey, record, cid = yield from _own_playlist(core, ref)
    items = [i for i in record.get("items", []) if i.get("subject", {}).get("uri") != uri]
    record["items"] = items
    record["updatedAt"] = _now()
    return (yield from _put(core, LIST, rkey, record, cid))


def rename_playlist(core: Core, ref: str, name: str) -> Op[Written]:
    if not name.strip():
        raise ValueError("a playlist needs a name")
    rkey, record, cid = yield from _own_playlist(core, ref)
    record["name"] = name.strip()
    record["updatedAt"] = _now()
    return (yield from _put(core, LIST, rkey, record, cid))


def delete_playlist(core: Core, ref: str) -> Op[None]:
    yield from _own_playlist(core, ref)
    yield from delete_record(core, _list_uri(ref), LIST)
