"""Drop the public index in a scratch database, read it back, compare it with the site.

plyr_index should be a copy of public records: safe to lose, because everyone's
repository still has them. This proves it. In a scratch Postgres it

1. applies the migrations and fills in what only plyr.fm knows,
2. drops the plyr_index schema and makes it again, empty,
3. reads every account's repository again (MODE=catalog_reconciler, the way a
   real rebuild would run), and
4. checks that nothing outside plyr_index changed, then asks this api and the
   live one the same questions and explains every difference.

It exits 1 when a difference has no known reason. It only reads the live site.

    just rehearse-rebuild postgresql://zig_test:zig_test@127.0.0.1:5435/zig_test

With only that, plays and listening rules come from what the live site shows,
so facts it doesn't show are listed as "kept by plyr.fm" when they differ.
--restored names a database on the same server holding a restored backup
(services/backup/README.md); its own facts are used, nothing is excused as
missing, and its plyr_index is dropped.

Reading everyone's repository takes about 20 minutes, one account at a time.
--compare-again repeats only the comparison, on the database the last run left.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parents[1]
LIVE = "https://api.plyr.fm"
RELAY = "https://relay1.us-east.bsky.network"
SCRATCH = "plyr_rebuild_rehearsal"
COLLECTIONS = {
    "TRACK_COLLECTION_NSID": "fm.plyr.track",
    "LIST_COLLECTION_NSID": "fm.plyr.list",
    "PROFILE_COLLECTION_NSID": "fm.plyr.actor.profile",
    "LIKE_COLLECTION_NSID": "fm.plyr.like",
    "COMMENT_COLLECTION_NSID": "fm.plyr.comment",
}

# Why a field may differ. Anything not named here fails the rehearsal.
BOOKKEEPING = "when and at which commit it was read"
KEPT = "kept by plyr.fm, not in this scratch database"
MEASURED = "measured from the audio after a rebuild"
AVATAR = "avatars are looked up again on their own schedule"
UNREAD = "from an account that couldn't be read today"
REASONS = [
    (r"projection\..*|record\.revision", BOOKKEEPING),
    (r"metadata\.duration_seconds", MEASURED),
    (r".*avatar_url", AVATAR),
    (
        r"legacy_id|sources\..*|media\.(origins|artifacts|artwork).*"
        r"|metrics\.(play_count|total_plays|available_count)|access\..*|moderation\..*",
        KEPT,
    ),
]

Rows = dict[str, dict[str, Any]]


def on_loopback(url: str) -> bool:
    return urllib.parse.urlsplit(url).hostname in ("127.0.0.1", "localhost", "::1")


def with_database(url: str, name: str) -> str:
    return urllib.parse.urlunsplit(
        urllib.parse.urlsplit(url)._replace(path=f"/{name}", query="")
    )


class Api:
    def __init__(self, base: str) -> None:
        self.base = base

    def call(self, method: str, query: dict | None = None, body: Any = None) -> Any:
        url = f"{self.base}/xrpc/fm.plyr.unspecced.{method}"
        if query:
            url += "?" + urllib.parse.urlencode(query)
        request = urllib.request.Request(
            url,
            data=None if body is None else json.dumps(body).encode(),
            headers={
                "User-Agent": "rebuild-rehearsal",
                "Content-Type": "application/json",
            },
        )
        for attempt in range(6):
            try:
                with urllib.request.urlopen(request, timeout=40) as response:
                    return json.load(response)
            except urllib.error.HTTPError as error:
                if error.code not in (429, 502, 503) or attempt == 5:
                    raise
                time.sleep(2 * (attempt + 1))
        raise AssertionError("unreachable")

    def pages(self, method: str, query: dict) -> list[dict]:
        rows: list[dict] = []
        cursor = None
        while True:
            page = self.call(
                method,
                {**query, "limit": 100, **({"cursor": cursor} if cursor else {})},
            )
            rows += page["data"]
            cursor = page.get("next_cursor")
            if not cursor:
                return rows

    def tracks(self, uris: list[str]) -> Rows:
        batches = [uris[i : i + 100] for i in range(0, len(uris), 100)]
        with concurrent.futures.ThreadPoolExecutor(4) as workers:
            found = workers.map(
                lambda batch: self.call("resolveTracks", body={"uris": batch})["data"],
                batches,
            )
            return {track["record"]["uri"]: track for batch in found for track in batch}

    def lists(self, method: str, parameter: str, dids: list[str]) -> Rows:
        with concurrent.futures.ThreadPoolExecutor(4) as workers:
            found = workers.map(lambda did: self.pages(method, {parameter: did}), dids)
            return {row["record"]["uri"]: row for rows in found for row in rows}


def kept_facts(database: str) -> dict[str, str]:
    """A fingerprint of every table outside the index."""
    with psycopg.connect(database) as connection:
        tables = connection.execute(
            "SELECT schemaname, tablename FROM pg_tables "
            "WHERE schemaname LIKE 'plyr\\_%' AND schemaname <> 'plyr_index' "
            # rewritten by the rebuild itself: when each list was last read whole
            "AND tablename <> 'list_first_seen' ORDER BY 1, 2"
        ).fetchall()
        return {
            f"{schema}.{table}": connection.execute(
                sql.SQL(
                    "SELECT count(*) || ':' || "
                    "coalesce(sum(hashtextextended(t::text, 0)::numeric), 0) FROM {} AS t"
                ).format(sql.Identifier(schema, table))
            ).fetchone()[0]
            for schema, table in tables
        }


def seed(database: str, tracks: Rows) -> None:
    """Plays and listening rules of the tracks the live site lists."""
    now_us = time.time_ns() // 1000
    plays, policies = [], []
    for uri, track in tracks.items():
        if track["metrics"]["play_count"]:
            plays.append((uri, track["metrics"]["play_count"], now_us))
        visibility = track["access"]["visibility"]
        labels = track["moderation"]["operator_labels"]
        decision = track["moderation"]["override"]
        ruled = bool(labels or decision)
        if visibility != "public" or ruled:
            shown = visibility if visibility != "public" else None
            policies.append(
                (
                    uri,
                    shown,
                    "legacy_import" if shown else None,
                    now_us if shown else None,
                    json.dumps(labels),
                    decision,
                    "legacy_import" if ruled else None,
                    now_us if ruled else None,
                )
            )
    with psycopg.connect(database) as connection, connection.cursor() as cursor:
        cursor.executemany(
            "INSERT INTO plyr_playback.track_metrics VALUES (%s, %s, 'legacy_import', %s)",
            plays,
        )
        cursor.executemany(
            "INSERT INTO plyr_moderation.track_policies (record_uri, visibility, "
            "access_write_source, access_observed_at_us, operator_labels, "
            "moderation_decision, moderation_write_source, moderation_observed_at_us) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            policies,
        )
    print(f"  {len(plays)} play totals, {len(policies)} listening rules")


def drop_index(database: str) -> None:
    schema = subprocess.run(
        ["pg_dump", "--schema-only", "--schema=plyr_index", database],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    with psycopg.connect(database) as connection:
        connection.execute("DROP SCHEMA plyr_index CASCADE")
    subprocess.run(
        ["psql", database, "-X", "-q", "-1", "-v", "ON_ERROR_STOP=1"],
        input=schema,
        check=True,
        text=True,
        stdout=subprocess.DEVNULL,
    )


def rebuild(binary: str, environment: dict[str, str]) -> set[str]:
    """Reads every account again; returns the ones that couldn't be read."""
    unread = set()
    process = subprocess.Popen(
        [binary],
        env={**environment, "MODE": "catalog_reconciler"},
        stderr=subprocess.PIPE,
        text=True,
    )
    assert process.stderr
    read = 0
    for line in process.stderr:
        if match := re.search(r"catalog repository (did:\S+): (\w+)$", line.strip()):
            did, outcome = match.groups()
            read += 1
            if outcome not in ("applied", "idempotent", "stale"):
                unread.add(did)
                print(f"  {did} {outcome}", flush=True)
            if read % 100 == 0:
                print(f"  {read} accounts", flush=True)
        elif "catalog reconciliation:" in line:
            print("  " + line.strip().split(": ", 1)[1])
    # It fails when it rejects a repository. Those are in `unread`, and whatever
    # is missing because of them is a difference below.
    if process.wait() and not unread:
        raise SystemExit("the rebuild failed")
    return unread


def flatten(value: Any, path: str = "") -> Iterator[tuple[str, str]]:
    if isinstance(value, dict):
        for name, inner in value.items():
            yield from flatten(inner, f"{path}.{name}" if path else name)
    elif isinstance(value, list) and value and isinstance(value[0], dict):
        for inner in value:
            yield from flatten(inner, f"{path}[]")
    else:
        yield path, json.dumps(value)


def fields(row: dict) -> dict[str, list[str]]:
    found = defaultdict(list)
    for path, value in flatten(row):
        found[path].append(value)
    return found


def owner(uri: str) -> str:
    return uri.split("/")[2]


class Comparison:
    def __init__(self, unread: set[str], restored: bool) -> None:
        self.unread, self.restored = unread, restored
        self.explained: dict[tuple[str, str], int] = defaultdict(int)
        self.unexplained: list[str] = []

    def note(self, what: str, reason: str | None, detail: str) -> None:
        if reason is None or (reason == KEPT and self.restored):
            self.unexplained.append(f"{what}: {detail}")
        else:
            self.explained[(what, reason)] += 1

    def reason(self, path: str, live: list[str], ours: list[str]) -> str | None:
        # one fewer like per account we couldn't read, never more
        if path == "metrics.like_count":
            missing = int(live[0]) - int(ours[0])
            return UNREAD if 0 < missing <= len(self.unread) else None
        return next((why for rule, why in REASONS if re.fullmatch(rule, path)), None)

    def rows(self, kind: str, live: Rows, ours: Rows) -> None:
        print(f"  {kind}: {len(live)} on the site, {len(ours)} rebuilt")
        for uri in live.keys() - ours.keys():
            reason = UNREAD if owner(uri) in self.unread else None
            self.note(f"{kind} only on the site", reason, uri)
        for uri in ours.keys() - live.keys():
            self.note(f"{kind} only in the rebuild", KEPT, uri)
        for uri in live.keys() & ours.keys():
            theirs, mine = fields(live[uri]), fields(ours[uri])
            for path in theirs.keys() | mine.keys():
                a, b = theirs.get(path, []), mine.get(path, [])
                if a != b:
                    self.note(
                        f"{kind} {path}", self.reason(path, a, b), f"{uri} {a} {b}"
                    )


def serve(binary: str, environment: dict[str, str]) -> tuple[subprocess.Popen, Api]:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    process = subprocess.Popen(
        [binary],
        env={**environment, "MODE": "api", "PORT": str(port)},
        stderr=subprocess.DEVNULL,
    )
    base = f"http://127.0.0.1:{port}"
    for _ in range(100):
        try:
            urllib.request.urlopen(f"{base}/ready", timeout=2).close()
            return process, Api(base)
        except OSError:
            time.sleep(0.1)
    process.kill()
    raise SystemExit("the api didn't start")


def rehearse(
    arguments: argparse.Namespace,
    name: str,
    database: str,
    live: Api,
    environment: dict[str, str],
) -> None:
    print(f"1. {'restored backup' if arguments.restored else 'new database'} {name}")
    with psycopg.connect(arguments.server, autocommit=True) as admin:
        target = sql.Identifier(name)
        if not arguments.restored:
            admin.execute(
                sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(target)
            )
            admin.execute(sql.SQL("CREATE DATABASE {}").format(target))
        admin.execute(
            sql.SQL("COMMENT ON DATABASE {} IS 'plyr-zig-test'").format(target)
        )
    if not arguments.restored:
        with psycopg.connect(database) as connection:
            connection.execute((ROOT / "scripts/legacy_schema.sql").read_text())
    subprocess.run(
        [ROOT / "scripts/migrate"],
        env={**environment, "DATABASE_URL": database},
        check=True,
        stdout=subprocess.DEVNULL,
    )
    if not arguments.restored:
        listed = live.pages("listTracks", {})
        seed(database, {track["record"]["uri"]: track for track in listed})
    before = kept_facts(database)

    print("2. dropping plyr_index")
    drop_index(database)

    print("3. reading everyone's repository again")
    began = time.monotonic()
    unread = rebuild(arguments.binary, environment)
    print(f"  {(time.monotonic() - began) / 60:.0f} min")
    with psycopg.connect(database) as connection:
        connection.execute("DROP TABLE IF EXISTS public.rehearsal")
        connection.execute("CREATE TABLE public.rehearsal (before jsonb, unread jsonb)")
        connection.execute(
            "INSERT INTO public.rehearsal VALUES (%s, %s)",
            (json.dumps(before), json.dumps(sorted(unread))),
        )


def compare(
    arguments: argparse.Namespace,
    database: str,
    live: Api,
    environment: dict[str, str],
) -> None:
    print("4. comparing")
    with psycopg.connect(database) as connection:
        before, unread = connection.execute(
            "SELECT before, unread FROM public.rehearsal"
        ).fetchone()
    comparison = Comparison(set(unread), bool(arguments.restored))
    after = kept_facts(database)
    # reading a list notes when its tracks joined it, if nothing did before
    changed = {
        table
        for table in before
        if before[table] != after.get(table)
        and table != "plyr_catalog.list_member_adds"
    }
    for table in sorted(changed):
        comparison.note("kept table changed", None, table)
    print(f"  {len(before) - len(changed)} of {len(before)} kept tables unchanged")

    with psycopg.connect(database) as connection:
        uris = [
            uri
            for (uri,) in connection.execute(
                "SELECT record_uri FROM plyr_index.track_records WHERE NOT deleted"
            )
        ]
        listers = [
            did
            for (did,) in connection.execute(
                "SELECT DISTINCT owner_did FROM plyr_index.list_records"
            )
        ]
    listed = [track["record"]["uri"] for track in live.pages("listTracks", {})]
    uris = sorted({*uris, *listed})
    process, ours = serve(arguments.binary, environment)
    try:
        comparison.rows("tracks", live.tracks(uris), ours.tracks(uris))
        for kind, method, parameter in (
            ("albums", "listAlbums", "artistDid"),
            ("playlists", "listPlaylists", "ownerDid"),
        ):
            comparison.rows(
                kind,
                live.lists(method, parameter, listers),
                ours.lists(method, parameter, listers),
            )
    finally:
        process.terminate()
        process.wait()

    for (what, reason), count in sorted(comparison.explained.items()):
        print(f"  {count:5} {what}: {reason}")
    for line in comparison.unexplained[:40]:
        print(f"  UNEXPLAINED {line}")
    print(f"{len(comparison.unexplained)} unexplained")
    sys.exit(bool(comparison.unexplained))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("server", help="a scratch Postgres on this machine")
    parser.add_argument("--restored", metavar="DATABASE", help="see above")
    parser.add_argument("--compare-again", action="store_true", help="see above")
    parser.add_argument("--binary", default=str(ROOT / "zig-out/bin/plyr-backend"))
    arguments = parser.parse_args()
    if not on_loopback(arguments.server):
        parser.error("the scratch Postgres must be on this machine")

    name = arguments.restored or SCRATCH
    database = with_database(arguments.server, name)
    live = Api(LIVE)
    environment = {
        **os.environ,
        **COLLECTIONS,
        "INDEX_MODE": "required",
        "DATABASE_URL": database,
        "WORKER_DATABASE_URL": database,
        "CATALOG_DISCOVERY_RELAY": RELAY,
    }

    if not arguments.compare_again:
        rehearse(arguments, name, database, live, environment)
    compare(arguments, database, live, environment)


if __name__ == "__main__":
    main()
