"""Verify queue suggestions through the real API on a disposable database."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import uuid
from urllib.parse import quote, urlsplit, urlunsplit

import psycopg
from psycopg import sql

from bench_http import HttpTarget, _unused_port, _wait_until_ready
from test_read_http import ADMIN_URL, ROOT, _prepare, _request

TRACK = "at://did:plc:bench/fm.plyr.dev.track/track-{}"


def main() -> None:
    database = f"zig_suggestions_{uuid.uuid4().hex[:12]}"
    database_url = urlunsplit(urlsplit(ADMIN_URL)._replace(path=f"/{database}"))
    with psycopg.connect(ADMIN_URL, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
        try:
            _prepare(database_url, database)
            exercise(database_url)
        finally:
            admin.execute(
                sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    sql.Identifier(database)
                )
            )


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

            def numbers(query: str) -> list[int]:
                status, body = _request(
                    target, f"/xrpc/fm.plyr.dev.unspecced.getTrackSuggestions?{query}"
                )
                assert status == 200, (query, status, body)
                payload = json.loads(body)
                assert payload["object"] == "track_suggestions"
                return [
                    int(item["record"]["rkey"].split("-")[1])
                    for item in payload["data"]
                ]

            def seeds(*values: int) -> str:
                return "&".join(f"seed={quote(TRACK.format(n))}" for n in values)

            # track N is liked by likers 1..N, so every track from 50 up shares
            # all fifty of track-50's likers; the more liked ones come first.
            assert numbers(f"{seeds(50)}&limit=5") == [100, 99, 98, 97, 96]
            # what the caller already has never comes back
            assert numbers(
                f"{seeds(50)}&exclude={quote(TRACK.format(100))}&limit=3"
            ) == [99, 98, 97]
            # track-5 sits in the playlist and album with tracks 1-20, so those
            # outrank tracks that only share its likers
            assert numbers(f"{seeds(5)}&limit=5") == [20, 19, 18, 17, 16]
            # several seeds: none of them is suggested back
            assert not {50, 60} & set(numbers(f"{seeds(50, 60)}&limit=10"))
            # moderation still applies
            db.execute(
                "UPDATE plyr_index.track_policies SET moderation_decision = 'exclude' WHERE record_uri = %s",
                (TRACK.format(99),),
            )
            assert numbers(f"{seeds(50)}&limit=3") == [100, 98, 97]
            # a private seed is not a seed
            db.execute(
                "UPDATE plyr_index.track_policies SET visibility = 'private' WHERE record_uri = %s",
                (TRACK.format(50),),
            )
            assert numbers(f"{seeds(50)}&limit=3") == []
            db.execute(
                "UPDATE plyr_index.track_policies SET visibility = NULL WHERE record_uri = %s",
                (TRACK.format(50),),
            )
            # likers whose accounts are gone stop counting: five such
            # accounts liked both track-2 and track-60
            cid = "bafyreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku"
            for n in range(5):
                db.execute(
                    "INSERT INTO plyr_index.account_availability "
                    "(repo_did, available, evidence_source, observed_at_us) "
                    "VALUES (%s, false, 'verified_repository', 1)",
                    (f"did:plc:gone{n}",),
                )
                for liked in (2, 60):
                    db.execute(
                        "INSERT INTO plyr_index.like_records VALUES "
                        "(%s, %s, %s, 'fm.plyr.dev.like', %s, %s, %s, "
                        "'2026-08-09T11:00:00Z', false, %s, '3jqfcqzm3fo2j', 1)",
                        (
                            f"at://did:plc:gone{n}/fm.plyr.dev.like/t{liked}",
                            cid,
                            f"did:plc:gone{n}",
                            f"t{liked}",
                            TRACK.format(liked),
                            cid,
                            cid,
                        ),
                    )
            assert 60 not in numbers(f"{seeds(2)}&limit=3")
            db.execute(
                "UPDATE plyr_index.account_availability SET available = true "
                "WHERE repo_did LIKE 'did:plc:gone%%'"
            )
            got = numbers(f"{seeds(2)}&limit=5")
            assert got[0] == 60, ("control: live likers count", got)
            # unknown seeds suggest nothing rather than failing
            assert (
                numbers(f"seed={quote('at://did:plc:nobody/fm.plyr.dev.track/x')}")
                == []
            )
            # the longest list the apps send: 20 seeds and 60 to leave out
            longest = "&".join(
                f"{'seed' if n < 20 else 'exclude'}="
                + quote(f"at://did:plc:{n:024}/fm.plyr.dev.track/{n:013}", safe="")
                for n in range(80)
            )
            assert numbers(f"{longest}&limit=24") == []
            for bad in (
                "",
                "limit=3",
                "seed=https://example.com",
                f"{seeds(50)}&limit=25",
            ):
                status, _ = _request(
                    target, f"/xrpc/fm.plyr.dev.unspecced.getTrackSuggestions?{bad}"
                )
                assert status == 400, bad
            print(
                "suggestions rank by shared likers and lists, exclude, moderate and validate"
            )
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)


if __name__ == "__main__":
    main()
