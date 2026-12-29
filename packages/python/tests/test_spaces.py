from __future__ import annotations

import asyncio
import base64
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, Mock, patch

import httpx
import pytest
from atproto_oauth import AsyncOAuthSession, OAuthSession
from plyrfm import (
    AsyncPlyrClient,
    AuthRequired,
    InvalidSpace,
    PlyrClient,
    PlyrError,
    UploadUnconfirmed,
    new_upload_key,
)
from plyrfm._internal.spaces import READ_SCOPE, WRITE_SCOPE
from plyrfm.cli import app

V = json.loads((Path(__file__).parents[1] / "protocol/owner-track.json").read_text())
SPACE = V["space"]
REPO = {"space": SPACE, "repo": V["owner"], "collection": "fm.plyr.track"}
PDS = "https://pds.example"


def session(asynchronous: bool = False) -> Any:
    s = Mock(spec=AsyncOAuthSession if asynchronous else OAuthSession)
    s.did = V["owner"]
    s.pds_endpoint = PDS
    s.httpx_auth = httpx.BasicAuth("test", "only")
    return s


class Server:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.records: dict[str, Any] = {}
        self.exists = False
        self.policy = V["policy"].copy()
        self.members: list[str] = []
        self.lose = False

    def __call__(self, r: httpx.Request) -> httpx.Response:
        assert str(r.url).startswith(PDS + "/xrpc/com.atproto.")
        assert "authorization" in r.headers
        name = r.url.path.split("com.atproto.")[1]
        self.calls.append(name)
        q = dict(r.url.params)
        assert r.method == ("GET" if q else "POST")
        if name == "space.getSpace":
            assert q == {"space": SPACE}
            if not self.exists:
                return httpx.Response(400, json={"error": "SpaceNotFound"})
            return httpx.Response(200, json={"space": SPACE, "policy": self.policy})
        if name == "space.createSpace":
            assert json.loads(r.content) == {
                "spaceType": "fm.plyr.privateMedia",
                "skey": "self",
                "policy": V["policy"],
            }
            self.exists = True
            return httpx.Response(200, json={"space": SPACE})
        if name == "memberspace.listMembers":
            assert q == {"space": SPACE, "limit": "1"}
            return httpx.Response(200, json={"members": self.members})
        if name == "repo.uploadBlob":
            field = "audioBlob" if r.content.startswith(b"ID3") else "imageBlob"
            blob = V["record"][field]
            assert r.headers["content-type"] == blob["mimeType"]
            return httpx.Response(200, json={"blob": blob})
        if name == "space.listRecords":
            assert q == {**REPO, "limit": "1", "cursor": "a+/="}
            return httpx.Response(
                200,
                json={
                    "records": [
                        {
                            "collection": REPO["collection"],
                            "rkey": V["rkey"],
                            "cid": "cid",
                            "value": V["record"],
                        }
                    ],
                    "cursor": "next",
                },
            )
        body = q or json.loads(r.content)
        key = body["rkey"]
        uri = f"{SPACE}/{V['owner']}/fm.plyr.track/{key}"
        if name == "space.getRecord":
            assert body == {**REPO, "rkey": key}
            return httpx.Response(200, json={"uri": uri, "cid": "cid", "value": self.records[key]})
        assert name == "space.createRecord"
        assert body == {**REPO, "rkey": key, "record": body["record"]}
        if key in self.records:
            return httpx.Response(400, json={"error": "RecordAlreadyExists"})
        self.records[key] = body["record"]
        if self.lose:
            raise httpx.ReadTimeout("lost")
        return httpx.Response(200, json={"uri": uri, "cid": "cid"})

    def client(self) -> PlyrClient:
        return PlyrClient(
            oauth=session(),
            http=httpx.Client(transport=httpx.MockTransport(self), follow_redirects=True),
        )


@pytest.fixture
def upload(tmp_path: Path) -> dict[str, Any]:
    args = V["input"].copy()
    for name, field, ext in [("audio", "file", "mp3"), ("cover", "image", "png")]:
        path = tmp_path / f"file.{ext}"
        value = args.pop(name)
        path.write_bytes(base64.b64decode(value) if name == "cover" else value.encode())
        args[field] = path
    return dict(**args, private=True, upload_key=V["rkey"])


@pytest.mark.parametrize("lose", [False, True])
def test_vector_and_recovery(upload: dict[str, Any], lose: bool) -> None:
    server = Server()
    server.lose = lose
    with server.client() as client:
        saved = client.tracks.upload(**upload)
        assert saved.status == "private" and saved.uri == V["uri"]
        with pytest.raises(ValueError, match="no public URL"):
            _ = saved.url
        assert server.calls == V["calls"] + (["space.getRecord"] if lose else [])
        assert server.records == {V["rkey"]: V["record"]}
        assert client.tracks.upload(**upload) == saved
        with pytest.raises(InvalidSpace, match="conflict"):
            upload["title"] = "different"
            client.tracks.upload(**upload)
        assert server.records == {V["rkey"]: V["record"]}


def test_listing() -> None:
    server = Server()
    with server.client() as client:
        assert len(client.tracks.private()) == 0
        assert server.calls == ["space.getSpace"]
        server.exists = True
        page = client.tracks.private(limit=1, cursor="a+/=")
        assert page.has_more and page.next_cursor == "next"
        assert page[0].uri == V["uri"]
        assert page[0].audio_cid == V["record"]["audioBlob"]["ref"]["$link"]
        assert page[0].duration_seconds == 128


@pytest.mark.parametrize(
    "field",
    [
        "publicRead",
        "publicWrite",
        "publishMembers",
        "publishPolicy",
        "allowedApps",
        "$type",
        "members",
    ],
)
def test_unsafe_space(field: str, upload: dict[str, Any]) -> None:
    server = Server()
    server.exists = True
    if field == "members":
        server.members = ["other"]
    else:
        server.policy[field] = True
    with server.client() as client, pytest.raises(InvalidSpace):
        client.tracks.upload(**upload)
    assert "repo.uploadBlob" not in server.calls


@pytest.mark.parametrize("code", [401, 403, 404, 307])
def test_denied_is_not_empty_or_redirected(code: int) -> None:
    def deny(r: httpx.Request) -> httpx.Response:
        assert r.url.host == "pds.example"
        return httpx.Response(
            code, json={"error": "InvalidToken"}, headers={"location": "https://other.example/"}
        )

    with (
        PlyrClient(
            oauth=session(),
            http=httpx.Client(transport=httpx.MockTransport(deny), follow_redirects=True),
        ) as client,
        pytest.raises(PlyrError) as err,
    ):
        client.tracks.private()
    assert isinstance(err.value, AuthRequired) == (code in (401, 403))


def test_no_public_fallback(upload: dict[str, Any]) -> None:
    with PlyrClient(handle="example.test", app_password="test") as client:
        with pytest.raises(AuthRequired, match="OAuth"):
            client.tracks.private()
        with pytest.raises(AuthRequired, match="OAuth"):
            client.tracks.upload(**upload)
    with Server().client() as client, pytest.raises(AuthRequired):
        client.tracks.upload(upload["file"], "oops")


def test_keys_are_unique_under_contention() -> None:
    with ThreadPoolExecutor(8) as pool:
        keys = list(pool.map(lambda _: new_upload_key(), range(2000)))
    assert len(set(keys)) == len(keys)


async def test_async_limit_and_cancellation(upload: dict[str, Any]) -> None:
    server = Server()
    server.exists = True
    ready = asyncio.Event()
    release = asyncio.Event()
    active = peak = 0

    async def send(r: httpx.Request) -> httpx.Response:
        nonlocal active, peak
        if r.url.path.endswith("uploadBlob"):
            active += 1
            peak = max(peak, active)
            if active == 2:
                ready.set()
            try:
                await release.wait()
            finally:
                active -= 1
        return server(r)

    http = httpx.AsyncClient(transport=httpx.MockTransport(send))
    async with AsyncPlyrClient(oauth=session(True), http=http, max_uploads=2) as client:

        def next_input() -> dict[str, Any]:
            return {**upload, "upload_key": new_upload_key()}

        tasks = [asyncio.create_task(client.tracks.upload(**next_input())) for _ in range(5)]
        await asyncio.wait_for(ready.wait(), 3)
        tasks[0].cancel()
        with pytest.raises(asyncio.CancelledError):
            await tasks[0]
        assert (await client.tracks.private(limit=1, cursor="a+/="))[0].title == "era"
        release.set()
        await asyncio.wait_for(asyncio.gather(*tasks[1:]), 3)
        assert peak == 2 and len(server.records) == 4


def test_browser_login(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PLYR_APP_PASSWORD", "unused")
    with patch("plyrfm.client.OAuthClient.loopback") as factory:
        factory.return_value.login_with_browser.return_value = session()
        with PlyrClient.authorize("example.test") as client:
            assert client.me().did == V["owner"]
            assert client._core.settings.app_password is None
        factory.assert_called_once_with(scope=READ_SCOPE)
        factory.return_value.close.assert_called_once()
        assert "create" not in READ_SCOPE and "blob:" not in READ_SCOPE


async def test_async_authorize() -> None:
    with patch("plyrfm.client.AsyncOAuthClient.loopback") as factory:
        factory.return_value.login_with_browser = AsyncMock(return_value=session(True))
        factory.return_value.close = AsyncMock()
        async with AsyncPlyrClient.authorize("example.test", write=True) as client:
            assert (await client.me()).did == V["owner"]
        factory.assert_called_once_with(scope=WRITE_SCOPE)
        factory.return_value.close.assert_awaited_once()


def test_private_cli(
    upload: dict[str, Any], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv("PLYR_HANDLE", "example.test")
    server = Server()
    with patch.object(PlyrClient, "authorize") as authorize:
        authorize.return_value = server.client()
        app(
            [
                "tracks",
                "upload",
                str(upload["file"]),
                "era",
                "--private",
                "--upload-key",
                V["rkey"],
            ],
            result_action="return_value",
        )
        authorize.assert_called_once_with("example.test", write=True)
        output = capsys.readouterr().out
        assert "saved privately" in output and "https://" not in output
        authorize.return_value = server.client()
        app(
            ["tracks", "my", "--private", "--cursor", "a+/=", "--limit", "1"],
            result_action="return_value",
        )
        assert "era" in capsys.readouterr().out


def test_policy_changes_after_blob(upload: dict[str, Any]) -> None:
    server = Server()

    def change(r: httpx.Request) -> httpx.Response:
        result = server(r)
        if r.url.path.endswith("uploadBlob"):
            server.members.append("reader")
        return result

    with (
        PlyrClient(
            oauth=session(), http=httpx.Client(transport=httpx.MockTransport(change))
        ) as client,
        pytest.raises(InvalidSpace),
    ):
        client.tracks.upload(**upload)
    assert not server.records


def test_wrong_blob(upload: dict[str, Any]) -> None:
    server = Server()
    upload["file"].write_bytes(b"ID3edit")
    with server.client() as client, pytest.raises(InvalidSpace, match="blob"):
        client.tracks.upload(**upload)
    assert not server.records


def test_private_refs_stay_off_the_appview(upload: dict[str, Any]) -> None:
    server = Server()
    with server.client() as client:
        saved = client.tracks.upload(**upload)
        with pytest.raises(ValueError, match="no public ID"):
            _ = saved.id
        server.calls.clear()
        encoded = "trk_" + base64.urlsafe_b64encode(saved.uri.encode()).decode().rstrip("=")
        for ref in (saved.uri, encoded, "https://plyr.fm/track/" + encoded):
            with pytest.raises(ValueError, match=r"tracks\.private"):
                client.tracks.get(ref)
        assert not server.calls


def test_session_owns_identity(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PLYR_HANDLE", "other.test")
    with Server().client() as client:
        assert client.me().handle == V["owner"]
    with pytest.raises(ValueError, match="matching DID"):
        PlyrClient(handle="other.test", oauth=session())


@pytest.mark.parametrize("lost_read", [False, True])
def test_missing_acknowledgement(upload: dict[str, Any], lost_read: bool) -> None:
    server = Server()

    def send(r: httpx.Request) -> httpx.Response:
        response = server(r)
        if r.url.path.endswith("createRecord"):
            return httpx.Response(200, json={})
        if r.url.path.endswith("getRecord") and lost_read:
            raise httpx.ReadTimeout("lost")
        return response

    upload.pop("upload_key")
    with PlyrClient(
        oauth=session(), http=httpx.Client(transport=httpx.MockTransport(send))
    ) as client:
        if lost_read:
            with pytest.raises(UploadUnconfirmed) as error:
                client.tracks.upload(**upload)
            assert error.value.upload_key in server.records
        else:
            saved = client.tracks.upload(**upload)
            assert saved.uri.split("/")[-1] in server.records
        assert server.calls[-1] == "space.getRecord"


def test_space_creation_race(upload: dict[str, Any]) -> None:
    server = Server()

    def send(r: httpx.Request) -> httpx.Response:
        response = server(r)
        if r.url.path.endswith("createSpace"):
            return httpx.Response(400, json={"error": "SpaceAlreadyExists"})
        return response

    with PlyrClient(
        oauth=session(), http=httpx.Client(transport=httpx.MockTransport(send))
    ) as client:
        assert client.tracks.upload(**upload).uri == V["uri"]
    assert server.calls == V["calls"]
