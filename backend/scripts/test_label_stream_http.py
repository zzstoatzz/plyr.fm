"""Verify com.atproto.label.subscribeLabels through the real API on a disposable database.

A consumer (Bluesky's appview, say) gets the labeler's labels as #labels
frames in seq order, only those signed as the labeler's DID; a new label
arrives without reconnecting; a cursor past the newest label is refused with
FutureCursor.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import tempfile
import uuid
from urllib.parse import urlsplit, urlunsplit

import libipld
import psycopg
import websockets
from psycopg import sql

from bench_http import _unused_port, _wait_until_ready
from test_read_http import ADMIN_URL, ROOT, _prepare

ADMIN = os.environ.get("PLYR_ZIG_ADMIN_URL", ADMIN_URL)
LABELER = "did:web:labels.test"
# a throwaway secp256k1 secret; nothing here verifies signatures
KEY = "4f3edf983ac636a65a842ce7c78d9aa706d3b113bce9c46f30d7d21715b23b1d"
PATH = "/xrpc/com.atproto.label.subscribeLabels"


def main() -> None:
    database = f"zig_labels_{uuid.uuid4().hex[:12]}"
    database_url = urlunsplit(urlsplit(ADMIN)._replace(path=f"/{database}"))
    with psycopg.connect(ADMIN, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
        try:
            _prepare(database_url, database)
            with psycopg.connect(database_url) as connection:
                for prefix in ("0048", "0049"):
                    (migration,) = (ROOT / "migrations").glob(f"{prefix}_*.sql")
                    connection.execute(migration.read_text())
            exercise(database_url)
        finally:
            admin.execute(
                sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    sql.Identifier(database)
                )
            )


def label(db: psycopg.Connection, uri: str, val: str, src: str = LABELER) -> None:
    db.execute(
        "INSERT INTO plyr_moderation.labels (src, uri, val, neg, cts, sig) "
        "VALUES (%s, %s, %s, false, '2026-11-29T00:00:00.000Z', %s)",
        (src, uri, val, b"\x07" * 64),
    )


async def frames(url: str, count: int, timeout: float = 10) -> list[list]:
    async with websockets.connect(url, open_timeout=5) as ws:
        return [
            libipld.decode_dag_cbor_multi(await asyncio.wait_for(ws.recv(), timeout))
            for _ in range(count)
        ]


async def scenario(port: int, db: psycopg.Connection) -> None:
    base = f"ws://127.0.0.1:{port}{PATH}"
    label(db, "at://did:plc:a/fm.plyr.dev.track/1", "copyright-violation")
    label(db, "did:plc:b", "ai")
    # another labeler's label in the same table never goes out
    label(db, "at://did:plc:a/fm.plyr.dev.track/2", "porn", src="did:web:old.test")

    replay = await frames(f"{base}?cursor=0", 2)
    for header, _ in replay:
        assert header == {"op": 1, "t": "#labels"}, header
    bodies = [body for _, body in replay]
    assert [b["labels"][0]["val"] for b in bodies] == ["copyright-violation", "ai"], (
        bodies
    )
    assert bodies[0]["seq"] < bodies[1]["seq"]
    first = bodies[0]["labels"][0]
    assert (
        first["src"] == LABELER and first["sig"] == b"\x07" * 64 and first["ver"] == 1
    ), first

    # no cursor: every label from the start, then what comes next
    async with websockets.connect(base, open_timeout=5) as ws:
        replayed = [
            libipld.decode_dag_cbor_multi(await asyncio.wait_for(ws.recv(), 10))[1]
            for _ in bodies
        ]
        assert [b["seq"] for b in replayed] == [b["seq"] for b in bodies], replayed
        label(db, "at://did:plc:a/fm.plyr.dev.track/3", "sexual")
        header, body = libipld.decode_dag_cbor_multi(
            await asyncio.wait_for(ws.recv(), 10)
        )
        assert body["labels"][0]["val"] == "sexual", body
        assert body["seq"] > bodies[1]["seq"]

    async with websockets.connect(f"{base}?cursor=999999999", open_timeout=5) as ws:
        header, body = libipld.decode_dag_cbor_multi(
            await asyncio.wait_for(ws.recv(), 10)
        )
        assert header == {"op": -1} and body["error"] == "FutureCursor", (header, body)
        try:
            await asyncio.wait_for(ws.recv(), 5)
            raise AssertionError("the stream stayed open after FutureCursor")
        except websockets.ConnectionClosed:
            pass


def exercise(database_url: str) -> None:
    port = _unused_port()
    environment = {
        **os.environ,
        "MODE": "api",
        "PORT": str(port),
        "INDEX_MODE": "required",
        "DATABASE_URL": database_url,
        "DATABASE_POOL_SIZE": "2",
        "TRACK_COLLECTION_NSID": "fm.plyr.dev.track",
        "LIST_COLLECTION_NSID": "fm.plyr.dev.list",
        "PROFILE_COLLECTION_NSID": "fm.plyr.dev.actor.profile",
        "LIKE_COLLECTION_NSID": "fm.plyr.dev.like",
        "SPACE_SERVICE_DID": "did:web:labels.test",
        "SPACE_SERVICE_ENDPOINT": "https://labels.test",
        "LABELER_SIGNING_KEY": KEY,
        "LABELER_DID": LABELER,
    }
    binary = os.environ.get(
        "PLYR_LABELS_TEST_BINARY", str(ROOT / "zig-out/bin/plyr-backend")
    )
    with (
        tempfile.TemporaryFile() as logs,
        psycopg.connect(database_url, autocommit=True) as db,
    ):
        process = subprocess.Popen([binary], env=environment, stdout=logs, stderr=logs)
        try:
            _wait_until_ready(port, process)
            asyncio.run(scenario(port, db))
        except BaseException:
            logs.seek(0)
            print(logs.read().decode(errors="replace")[-4000:])
            raise
        finally:
            process.terminate()
            process.wait(timeout=10)
    print("label stream contract passed")


if __name__ == "__main__":
    main()
