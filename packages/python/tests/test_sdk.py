from __future__ import annotations

from pathlib import Path

import httpx
import pytest
from plyrfm import (
    AsyncPlyrClient,
    AuthRequired,
    NotFound,
    PlyrClient,
    Settings,
    id_from_uri,
    uri_from_id,
)
from plyrfm._internal.ids import parse_ref
from plyrfm._internal.images import picture_only
from plyrfm._internal.types import Track

from tests.fakes import API, DID, OTHER, Fake, track

# shared with packages/core, which does the same to a cover
IMAGES = Path(__file__).parents[2] / "core/tests/fixtures/images"


def client(fake: Fake, signed_in: bool = True) -> PlyrClient:
    settings = Settings(
        api_url=API,
        handle="me.test" if signed_in else None,
        app_password="pw" if signed_in else None,
        uploads_url="https://jams.example",
    )
    return PlyrClient(settings=settings, http=httpx.Client(transport=fake.transport()))


@pytest.fixture
def fake() -> Fake:
    f = Fake()
    f.tracks["a"] = track("a")
    return f


def test_ids_round_trip() -> None:
    uri = f"at://{DID}/fm.plyr.track/3lzx"
    assert id_from_uri(uri) == "trk_abcdefghijklmnopqrstuvwx.3lzx"
    assert uri_from_id(id_from_uri(uri)) == uri
    web = "at://did:web:example.com/fm.plyr.track/1"
    assert id_from_uri(web).startswith("trk_")
    assert uri_from_id(id_from_uri(web)) == web
    assert parse_ref("https://plyr.fm/track/trk_abcdefghijklmnopqrstuvwx.3lzx") == ("uri", uri)
    assert parse_ref("579") == ("legacy", 579)
    with pytest.raises(ValueError):
        parse_ref("not an id")


def test_reads_need_no_sign_in(fake: Fake) -> None:
    c = client(fake, signed_in=False)
    page = c.tracks.list(limit=5)
    assert [t.title for t in page] == ["song a"]
    assert page.next_cursor == "next"
    t = c.tracks.get(page[0].id)
    assert t.url == f"https://plyr.fm/track/{t.id}"
    assert t.artist_name == "someone"
    assert c.tracks.top()[0].uri == t.uri
    assert c.search("me")[0].url == "https://plyr.fm/u/me.test"
    assert all(r.url.host != "pds.example" for r in fake.calls)


def test_list_by_handle_resolves_did(fake: Fake) -> None:
    client(fake, signed_in=False).tracks.list(artist="me.test", tags=["a", "b"])
    listed = next(r for r in fake.calls if r.url.path.endswith("listTracks"))
    assert listed.url.params["artistDid"] == DID
    assert listed.url.params.get_list("tag") == ["a", "b"]


def test_writes_without_credentials_say_how(fake: Fake) -> None:
    with pytest.raises(AuthRequired, match="PLYR_APP_PASSWORD"):
        client(fake, signed_in=False).tracks.like("trk_zzzzzzzzzzzzzzzzzzzzzzzz.a")


def test_upload_writes_to_your_pds(fake: Fake, tmp_path: Path) -> None:
    song = tmp_path / "song.mp3"
    song.write_bytes(b"ID3" + b"\0" * 64)
    cover = tmp_path / "cover.png"
    cover.write_bytes((IMAGES / "shot.png").read_bytes())
    w = client(fake).tracks.upload(song, " title ", tags=["ambient", " "], image=cover, album="lp")
    assert w.status == "indexed"
    assert w.uri.startswith(f"at://{DID}/fm.plyr.track/")
    record = fake.records[("fm.plyr.track", w.uri.rsplit("/", 1)[1])]
    assert record["title"] == "title"
    assert record["artist"] == "me"
    assert record["fileType"] == "mp3"
    assert record["tags"] == ["ambient"]
    assert record["audioBlob"]["mimeType"] == "audio/mpeg"
    assert record["imageBlob"]["mimeType"] == "image/png"
    sent = [r.content for r in fake.calls if r.url.path.endswith("uploadBlob")]
    assert (IMAGES / "clean/shot.png").read_bytes() in sent
    assert "awaitRecord" in fake.paths()[-1]


@pytest.mark.parametrize("name", sorted(p.name for p in IMAGES.glob("*.*")))
def test_a_cover_keeps_only_what_draws_it(name: str) -> None:
    clean = (IMAGES / "clean" / name).read_bytes()
    assert picture_only((IMAGES / name).read_bytes()) == clean
    assert picture_only(clean) == clean


def test_upload_refuses_a_cover_it_cant_read(fake: Fake, tmp_path: Path) -> None:
    song, cover = tmp_path / "song.mp3", tmp_path / "cover.png"
    song.write_bytes(b"ID3")
    cover.write_bytes(b"\x89PNG")
    with pytest.raises(ValueError, match=r"cover\.png"):
        client(fake).tracks.upload(song, "title", image=cover)
    assert not any(p.endswith("uploadBlob") for p in fake.paths())


def flac(tmp_path: Path) -> Path:
    """two seconds at 44.1 kHz, as far as its header says."""
    packed = (44_100 << 44) | (1 << 41) | (15 << 36) | 88_200
    file = tmp_path / "x.flac"
    file.write_bytes(b"fLaC\x00\x00\x00\x22" + b"\0" * 10 + packed.to_bytes(8) + b"\0" * 31)
    return file


@pytest.fixture
def sleeps(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    slept: list[float] = []
    monkeypatch.setattr("plyrfm.client.time.sleep", slept.append)
    return slept


def test_a_flac_keeps_its_original_on_your_pds(
    fake: Fake, tmp_path: Path, sleeps: list[float]
) -> None:
    song = flac(tmp_path)
    fake.fail_part_once = True
    w = client(fake).tracks.upload(song, "x")
    assert w.status == "indexed"
    assert fake.storage["recordUri"] == w.uri
    assert fake.storage["state"] == "published"
    assert fake.storage["processing"]["outputBudget"] == 88_000 + 4 * 1024 * 1024
    assert b"".join(fake.parts[n] for n in sorted(fake.parts)) == song.read_bytes()
    record = fake.records[("fm.plyr.track", w.uri.rsplit("/", 1)[1])]
    assert record["audioBlob"]["mimeType"] == "audio/flac"
    assert record["audioBlob"]["size"] == song.stat().st_size
    assert record["audioUrl"].endswith(fake.storage["uploadId"])
    assert (record["fileType"], record["duration"]) == ("mp3", 2)
    assert sleeps == [2, 3]


async def test_a_flac_uploads_async_too(fake: Fake, tmp_path: Path) -> None:
    settings = Settings(
        api_url=API, handle="me.test", app_password="pw", uploads_url="https://jams.example"
    )
    http = httpx.AsyncClient(transport=fake.transport())
    async with AsyncPlyrClient(settings=settings, http=http) as c:
        w = await c.tracks.upload(flac(tmp_path), "x")
    assert "audioBlob" in fake.records[("fm.plyr.track", w.uri.rsplit("/", 1)[1])]


def test_a_flac_too_big_for_the_pds_still_publishes(
    fake: Fake, tmp_path: Path, sleeps: list[float]
) -> None:
    fake.blob_limit = 10
    w = client(fake).tracks.upload(flac(tmp_path), "x")
    record = fake.records[("fm.plyr.track", w.uri.rsplit("/", 1)[1])]
    assert "audioBlob" not in record
    assert record["audioUrl"]


def test_a_failed_conversion_writes_no_track(
    fake: Fake, tmp_path: Path, sleeps: list[float]
) -> None:
    fake.conversion_fails = True
    with pytest.raises(RuntimeError, match="couldn't convert"):
        client(fake).tracks.upload(flac(tmp_path), "x")
    assert fake.storage["state"] == "cancelled"
    assert not fake.records


def test_upload_refuses_what_it_cant_publish(fake: Fake, tmp_path: Path) -> None:
    for name, why in (("x.aiff", "convert"), ("x.flac", "not a FLAC")):
        (tmp_path / name).write_bytes(b"nope")
        with pytest.raises(ValueError, match=why):
            client(fake).tracks.upload(tmp_path / name, "x")
    assert not fake.calls


def test_like_is_idempotent_and_unlike_removes_all(fake: Fake) -> None:
    c = client(fake)
    c.tracks.like(fake.tracks["a"]["id"])
    c.tracks.like(fake.tracks["a"]["id"])
    likes = [k for k in fake.records if k[0] == "fm.plyr.like"]
    assert len(likes) == 1
    assert fake.records[likes[0]]["subject"] == {
        "uri": fake.tracks["a"]["record"]["uri"],
        "cid": "bafycid",
    }
    c.tracks.unlike(fake.tracks["a"]["id"])
    assert not [k for k in fake.records if k[0] == "fm.plyr.like"]


def test_update_only_your_own_tracks(fake: Fake) -> None:
    with pytest.raises(PermissionError):
        client(fake).tracks.update(fake.tracks["a"]["id"], title="mine now")
    fake.tracks["b"] = track("b", did=DID)
    fake.records[("fm.plyr.track", "b")] = {"title": "old", "album": "x", "unknownField": 1}
    w = client(fake).tracks.update(fake.tracks["b"]["id"], title="new", album="")
    assert w.status == "indexed"
    assert fake.records[("fm.plyr.track", "b")] == {"title": "new", "unknownField": 1}
    put = next(r for r in fake.calls if r.url.path.endswith("putRecord"))
    assert b'"swapRecord":"cidget"' in put.content


def test_playlist_lifecycle(fake: Fake) -> None:
    c = client(fake)
    w = c.playlists.create("mix")
    key = ("fm.plyr.list", w.uri.rsplit("/", 1)[1])
    assert fake.records[key]["listType"] == "playlist"
    c.playlists.add_track(w.uri, fake.tracks["a"]["id"])
    c.playlists.add_track(w.uri, fake.tracks["a"]["id"])
    assert len(fake.records[key]["items"]) == 1
    c.playlists.remove_track(w.uri, fake.tracks["a"]["id"])
    assert fake.records[key]["items"] == []
    c.playlists.rename(w.id, "mix 2")
    assert fake.records[key]["name"] == "mix 2"
    c.playlists.delete(w.uri)
    assert key not in fake.records


def test_albums_are_not_edited_as_playlists(fake: Fake) -> None:
    fake.records[("fm.plyr.list", "lp")] = {"listType": "album", "items": []}
    with pytest.raises(ValueError, match="album"):
        client(fake).playlists.rename(f"at://{DID}/fm.plyr.list/lp", "x")


@pytest.mark.parametrize(
    ("display_name", "expected"),
    [("new name", "new name"), ("", "old name"), ("me.test", "old name"), (DID, "old name")],
)
def test_a_track_is_by_the_accounts_current_name(display_name: str, expected: str) -> None:
    data = track("a")
    data["metadata"]["artist_name"] = "old name"
    data["artist"] = {"did": DID, "profile": {"handle": "me.test", "display_name": display_name}}
    assert Track.model_validate(data).artist_name == expected


def test_download_respects_the_artist(fake: Fake, tmp_path: Path) -> None:
    path = client(fake, signed_in=False).tracks.download(fake.tracks["a"]["id"], tmp_path)
    assert path.read_bytes() == b"ID3audio"
    assert path.suffix == ".mp3"
    fake.tracks["c"] = track("c", download_policy="off")
    with pytest.raises(PermissionError):
        client(fake, signed_in=False).tracks.download(fake.tracks["c"]["id"], tmp_path)


def test_expired_session_refreshes_once(fake: Fake) -> None:
    c = client(fake)
    c.me()
    fake.expire_next = True
    c.playlists.create("x")
    paths = fake.paths()
    assert "com.atproto.server.refreshSession" in paths
    retried = [r for r in fake.calls if r.url.path.endswith("createRecord")]
    assert retried[-1].headers["authorization"] == "Bearer a2"


def test_not_found(fake: Fake) -> None:
    with pytest.raises(NotFound):
        client(fake).tracks.get(f"at://{OTHER}/fm.plyr.track/missing")


async def test_async_client_matches(fake: Fake) -> None:
    settings = Settings(api_url=API, handle="me.test", app_password="pw")
    async with AsyncPlyrClient(
        settings=settings, http=httpx.AsyncClient(transport=fake.transport())
    ) as c:
        t = await c.tracks.get(fake.tracks["a"]["id"])
        await c.tracks.like(t.uri)
        assert (await c.me()).did == DID
    assert [k for k in fake.records if k[0] == "fm.plyr.like"]
