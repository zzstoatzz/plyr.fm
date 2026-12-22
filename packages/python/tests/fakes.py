"""a fake plyr.fm appview + PDS behind httpx.MockTransport."""

from __future__ import annotations

import json
from typing import Any

import httpx

DID = "did:plc:abcdefghijklmnopqrstuvwx"
OTHER = "did:plc:zzzzzzzzzzzzzzzzzzzzzzzz"
PDS = "https://pds.example"
API = "https://api.example"


def track(rkey: str = "3abc", did: str = OTHER, **access: Any) -> dict[str, Any]:
    uri = f"at://{did}/fm.plyr.track/{rkey}"
    return {
        "object": "track",
        "id": f"trk_{did.removeprefix('did:plc:')}.{rkey}",
        "record": {
            "uri": uri,
            "cid": "bafycid",
            "revision": None,
            "collection": "fm.plyr.track",
            "rkey": rkey,
        },
        "metadata": {
            "title": f"song {rkey}",
            "description": None,
            "album": None,
            "duration_seconds": 61.0,
            "created_at": "2026-12-01T00:00:00Z",
            "tags": ["ambient"],
        },
        "artist": {
            "did": did,
            "profile": {"handle": "someone.test", "display_name": "someone", "avatar_url": None},
        },
        "media": {"artwork": None},
        "access": {
            "visibility": "public",
            "download_policy": "open",
            "gate": None,
            "space_uri": None,
            **access,
        },
        "metrics": {"play_count": 3, "like_count": 1},
    }


def page(items: list[Any], cursor: str | None = None) -> dict[str, Any]:
    return {"object": "list", "data": items, "has_more": bool(cursor), "next_cursor": cursor}


class Fake:
    def __init__(self) -> None:
        self.calls: list[httpx.Request] = []
        self.records: dict[tuple[str, str], dict[str, Any]] = {}
        self.tracks: dict[str, dict[str, Any]] = {}
        self.expire_next = False
        self.n = 0

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle)

    def paths(self) -> list[str]:
        return [r.url.path.rsplit("/", 1)[-1] for r in self.calls]

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        url = request.url
        path = url.path
        if url.host == "plc.directory":
            return httpx.Response(
                200, json={"service": [{"id": "#atproto_pds", "serviceEndpoint": PDS}]}
            )
        if path == "/.well-known/atproto-did":
            return httpx.Response(200, text=DID)
        if url.host == "api.example":
            return self.appview(path.rsplit(".", 1)[-1], dict(url.params), request)
        if url.host == "pds.example":
            return self.pds(path.rsplit("/", 1)[-1], request)
        if url.host == "cdn.example":
            return httpx.Response(200, content=b"ID3audio", headers={"content-type": "audio/mpeg"})
        return httpx.Response(404, json={"error": "NotFound"})

    def appview(self, name: str, params: dict[str, str], request: httpx.Request) -> httpx.Response:
        if name == "getTrack":
            uri = params.get("uri")
            for t in self.tracks.values():
                if t["record"]["uri"] == uri or str(t.get("legacy_id")) == params.get("legacyId"):
                    return httpx.Response(200, json=t)
            return httpx.Response(404, json={"error": "NotFound", "message": "no such track"})
        if name == "listTracks":
            return httpx.Response(200, json=page(list(self.tracks.values()), "next"))
        if name == "getArtist":
            return httpx.Response(
                200,
                json={"object": "artist", "did": DID, "handle": "me.test", "display_name": "me"},
            )
        if name == "awaitRecord":
            return httpx.Response(200, json={"uri": params["uri"], "status": "indexed"})
        if name == "getPlayback":
            return httpx.Response(
                200,
                json={
                    "availability": {
                        "status": "available",
                        "delivery": {
                            "url": "https://cdn.example/a.mp3",
                            "media_type": "audio/mpeg",
                        },
                    }
                },
            )
        if name == "getTrackChart":
            return httpx.Response(
                200,
                json={
                    "period": "week",
                    "data": [{"rank": 1, "track": t} for t in self.tracks.values()],
                },
            )
        if name == "search":
            return httpx.Response(
                200,
                json=page(
                    [
                        {
                            "object": "search_result",
                            "type": "artist",
                            "id": DID,
                            "title": "me",
                            "owner": {"did": DID, "handle": "me.test", "display_name": "me"},
                        }
                    ]
                ),
            )
        if name == "getPlaylist":
            uri = params["uri"]
            rec = self.records.get(tuple(uri.split("/")[-2:]))  # type: ignore[arg-type]
            return httpx.Response(
                200,
                json={
                    "object": "playlist",
                    "id": "pls_x",
                    "record": {"uri": uri, "cid": "c"},
                    "metadata": {"name": rec["name"] if rec else "x"},
                    "owner": {"did": DID},
                    "members": [],
                },
            )
        return httpx.Response(200, json=page([]))

    def pds(self, nsid: str, request: httpx.Request) -> httpx.Response:
        if nsid == "com.atproto.server.createSession":
            return httpx.Response(
                200, json={"did": DID, "handle": "me.test", "accessJwt": "a1", "refreshJwt": "r1"}
            )
        if nsid == "com.atproto.server.refreshSession":
            return httpx.Response(200, json={"accessJwt": "a2", "refreshJwt": "r2"})
        if self.expire_next:
            self.expire_next = False
            return httpx.Response(400, json={"error": "ExpiredToken", "message": "expired"})
        if nsid == "com.atproto.repo.uploadBlob":
            return httpx.Response(
                200,
                json={
                    "blob": {
                        "$type": "blob",
                        "ref": {"$link": "bafyblob"},
                        "mimeType": request.headers["content-type"],
                        "size": len(request.content),
                    }
                },
            )
        body = json.loads(request.content) if request.content else {}
        params = dict(request.url.params)
        if nsid == "com.atproto.repo.createRecord":
            self.n += 1
            rkey = body.get("rkey") or f"r{self.n}"
            self.records[(body["collection"], rkey)] = body["record"]
            return httpx.Response(
                200, json={"uri": f"at://{DID}/{body['collection']}/{rkey}", "cid": f"cid{self.n}"}
            )
        if nsid == "com.atproto.repo.putRecord":
            self.records[(body["collection"], body["rkey"])] = body["record"]
            return httpx.Response(
                200,
                json={"uri": f"at://{DID}/{body['collection']}/{body['rkey']}", "cid": "cidput"},
            )
        if nsid == "com.atproto.repo.getRecord":
            rec = self.records.get((params["collection"], params["rkey"]))
            if rec is None:
                return httpx.Response(400, json={"error": "RecordNotFound"})
            return httpx.Response(200, json={"uri": "x", "cid": "cidget", "value": rec})
        if nsid == "com.atproto.repo.deleteRecord":
            self.records.pop((body["collection"], body["rkey"]), None)
            return httpx.Response(200, json={})
        if nsid == "com.atproto.repo.listRecords":
            recs = [
                {"uri": f"at://{DID}/{c}/{k}", "value": v}
                for (c, k), v in self.records.items()
                if c == params["collection"]
            ]
            return httpx.Response(200, json={"records": recs})
        return httpx.Response(400, json={"error": "Unknown"})
