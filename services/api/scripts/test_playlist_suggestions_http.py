"""Verify playlist suggestions through the real API on a disposable database."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import uuid
from typing import Any
from urllib.parse import quote, urlsplit, urlunsplit

import psycopg
from psycopg import sql

from bench_http import HttpTarget, _unused_port, _wait_until_ready
from test_read_http import ADMIN_URL, ROOT, _prepare, _request

CID = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku"
TRACK = "at://did:plc:bench/fm.plyr.dev.track/track-{}"
METHOD = "/xrpc/fm.plyr.dev.unspecced.getPlaylistSuggestions"
CURATOR = "did:plc:curator"


def main() -> None:
    database = f"zig_playlist_suggestions_{uuid.uuid4().hex[:12]}"
    database_url = urlunsplit(urlsplit(ADMIN_URL)._replace(path=f"/{database}"))
    with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
        try:
            _prepare(database_url, database)
            with psycopg.connect(database_url) as db:
                for prefix in ("0057", "0061"):
                    (migration,) = (ROOT / "migrations").glob(f"{prefix}_*.sql")
                    db.execute(migration.read_text())
                seed_curator(db)
            exercise(database_url)
        finally:
            admin.execute(
                sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    sql.Identifier(database)
                )
            )


def add_list(db: Any, owner: str, rkey: str, name: str, tracks: list[int]) -> None:
    uri = f"at://{owner}/fm.plyr.dev.list/{rkey}"
    db.execute(
        "INSERT INTO plyr_index.list_records (record_uri, record_cid, owner_did, collection, rkey, "
        "list_type, name, record_created_at, deleted, commit_cid, commit_rev, indexed_at_us) "
        "VALUES (%s, %s, %s, 'fm.plyr.dev.list', %s, 'playlist', %s, '2026-08-09T12:00:00Z', "
        "false, %s, '3jqfcqzm3fo2j', 1)",
        (uri, CID, owner, rkey, name, CID),
    )
    for position, number in enumerate(tracks):
        db.execute(
            "INSERT INTO plyr_index.list_members VALUES (%s, %s, %s, %s)",
            (uri, position, TRACK.format(number), CID),
        )


def embed(db: Any, number: int, x: float, y: float) -> None:
    vector = json.dumps([x, y] + [0.0] * 510)
    db.execute(
        "INSERT INTO plyr_index.track_embeddings (record_uri, record_cid, audio_ref, model, embedding) "
        "VALUES (%s, %s, 'blob', 'clap', %s::vector)",
        (TRACK.format(number), CID, vector),
    )


def seed_curator(db: Any) -> None:
    db.execute(
        "INSERT INTO plyr_index.account_availability "
        "(repo_did, available, evidence_source, observed_at_us) "
        "VALUES (%s, true, 'verified_repository', 1)",
        (CURATOR,),
    )
    db.execute(
        "INSERT INTO plyr_index.actor_identities (did, handle, display_name, refreshed_at_us, next_refresh_us) "
        "VALUES (%s, 'curator.example', 'Curator', 1, 1)",
        (CURATOR,),
    )
    add_list(db, CURATOR, "rides", "Winter rides", [60, 61])
    add_list(db, CURATOR, "beats", "Lo-Fi Beats", [70])
    # 60 and 62 point the same way, 63 the other
    embed(db, 60, 1.0, 0.0)
    embed(db, 62, 1.0, 0.1)
    embed(db, 63, -1.0, 0.0)
    embed(db, 70, 0.0, 1.0)
    embed(db, 71, 0.1, 1.0)


def exercise(database_url: str) -> None:
    port = _unused_port()
    target = HttpTarget("http", "127.0.0.1", port)
    environment = {
        **os.environ,
        "MODE": "api",
        "PORT": str(port),
        "INDEX_MODE": "required",
        "DATABASE_URL": database_url,
        "DATABASE_POOL_SIZE": "1",
        "TRACK_COLLECTION_NSID": "fm.plyr.dev.track",
        "LIST_COLLECTION_NSID": "fm.plyr.dev.list",
        "PROFILE_COLLECTION_NSID": "fm.plyr.dev.actor.profile",
        "LIKE_COLLECTION_NSID": "fm.plyr.dev.like",
    }
    binary = os.environ.get(
        "PLYR_DISCOVERY_TEST_BINARY", str(ROOT / "zig-out/bin/plyr-backend")
    )
    with (
        tempfile.TemporaryFile() as logs,
        psycopg.connect(database_url, autocommit=True) as db,
    ):
        process = subprocess.Popen([binary], env=environment, stdout=logs, stderr=logs)
        try:
            _wait_until_ready(port, process)

            def suggest(query: str) -> dict[int, dict[str, Any]]:
                status, body = _request(target, f"{METHOD}?{query}")
                assert status == 200, (query, status, body)
                payload = json.loads(body)
                assert payload["object"] == "playlist_suggestions"
                return {
                    int(item["track"]["record"]["rkey"].split("-")[1]): item
                    for item in payload["data"]
                }

            def seeds(*values: int) -> str:
                return "&".join(f"seed={quote(TRACK.format(n))}" for n in values)

            # the same playlist comes first and says whose it is; then the sound
            found = suggest(f"{seeds(60)}&limit=4")
            assert list(found)[:2] == [61, 62], list(found)
            reason = found[61]["reason"]
            assert reason["kind"] == "list"
            assert reason["list"]["name"] == "Winter rides"
            assert reason["list"]["owner"]["display_name"] == "Curator"
            assert reason["track"]["uri"] == TRACK.format(60)
            assert found[62]["reason"]["kind"] == "sound"
            assert found[62]["reason"]["track"]["uri"] == TRACK.format(60)

            # shared likers, named so a client can spot someone it knows
            found = suggest(f"{seeds(50)}&limit=3")
            assert {item["reason"]["kind"] for item in found.values()} == {"liked"}
            assert "did:plc:liker1" in found[next(iter(found))]["liked_by"]

            # before the first track, the name leads: playlists called something
            # like it, then what sounds like the tracks in them
            found = suggest("name=late%20lofi&limit=5")
            assert next(iter(found)) == 70, list(found)
            assert found[70]["reason"]["list"]["name"] == "Lo-Fi Beats"
            assert found[70]["reason"]["track"] is None
            assert found[71]["reason"]["kind"] == "sound"
            assert found[71]["reason"]["track"]["uri"] == TRACK.format(70)
            assert suggest("name=the%20mix") == {}

            # tags count too
            assert {
                item["reason"]["tag"] for item in suggest("name=ambient").values()
            } == {"ambient"}

            # your own playlists are no reason, and neither is one kept off listings
            def listed(query: str) -> bool:
                return any(
                    item["reason"]["list"] is not None
                    for item in suggest(query).values()
                )

            assert listed(seeds(60))
            assert not listed(f"{seeds(60)}&viewer={CURATOR}")
            db.execute(
                "INSERT INTO plyr_index.list_policies VALUES "
                "(%s, 'exclude', 'moderation_log', 1)",
                (f"at://{CURATOR}/fm.plyr.dev.list/rides",),
            )
            assert not listed(seeds(60))
            db.execute("DELETE FROM plyr_index.list_policies")

            # what the playlist has, or was turned down, never comes back
            assert 61 not in suggest(f"{seeds(60)}&exclude={quote(TRACK.format(61))}")
            assert 60 not in suggest(f"{seeds(60, 61)}&name=winter")

            # moderation and privacy still apply
            db.execute(
                "INSERT INTO plyr_index.track_policies (record_uri, visibility) VALUES (%s, 'private') "
                "ON CONFLICT (record_uri) DO UPDATE SET visibility = 'private'",
                (TRACK.format(61),),
            )
            assert 61 not in suggest(seeds(60))

            for bad in (
                "",
                "limit=3",
                "seed=https://example.com",
                f"{seeds(50)}&limit=25",
                "name=a&viewer=nate",
            ):
                status, _ = _request(target, f"{METHOD}?{bad}")
                assert status == 400, bad
            print("playlist suggestions rank, explain, exclude, moderate and validate")
        except BaseException:
            logs.seek(0)
            print(logs.read().decode()[-3000:])
            raise
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)


if __name__ == "__main__":
    main()
