"""End-to-end check that a real group host's moderators, and nobody else, get the queue.

Runs a local PLC directory, zds, group-host, a throwaway Postgres and the API
built by `zig build`. Nothing leaves this machine. Not part of `just check`,
because it needs built binaries of the other servers:

    ZDS_BIN=.../zds GROUP_HOST_BIN_DIR=.../target/debug PG_BIN_DIR=.../bin \
        uv run --no-project python scripts/test_moderation_group.py

GROUP_HOST_BIN_DIR holds `group-host` and `atgrp` (last run against 0.12.0).
Set TEST_GROUP_NOTIFICATIONS=1 with the worker fixture built for DM previews.
"""

from __future__ import annotations

import http.server
import json
import os
import pathlib
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, ClassVar

BACKEND = pathlib.Path(__file__).resolve().parents[1]
ZDS = pathlib.Path(os.environ["ZDS_BIN"])
PG = pathlib.Path(os.environ["PG_BIN_DIR"])
GH = pathlib.Path(os.environ["GROUP_HOST_BIN_DIR"])
PLYR_DID = "did:web:api.plyr.test"
METHOD = "org.atgrp.listJoinRequests"


def port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def call(
    url: str, method: str = "GET", body: dict | None = None, headers: dict | None = None
) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    h = {**({"content-type": "application/json"} if data else {}), **(headers or {})}
    try:
        r = urllib.request.urlopen(
            urllib.request.Request(url, data=data, method=method, headers=h), timeout=15
        )
    except urllib.error.HTTPError as e:
        r = e
    with r:
        raw = r.read()
    try:
        return r.status, json.loads(raw or b"{}")
    except ValueError:
        return r.status, {"raw": raw[:200].decode("utf-8", "replace")}


def wait(url: str, name: str, tries: int = 150) -> None:
    for _ in range(tries):
        try:
            if call(url)[0] == 200:
                return
        except OSError:
            pass
        time.sleep(0.1)
    raise SystemExit(f"{name} did not start")


class Plc(http.server.BaseHTTPRequestHandler):
    ops: ClassVar[dict[str, list]] = {}

    def log_message(self, *a: Any) -> None:
        pass

    def reply(self, status: int, body: dict) -> None:
        out = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_POST(self) -> None:
        did = urllib.parse.unquote(self.path[1:])
        self.ops.setdefault(did, []).append(
            json.loads(self.rfile.read(int(self.headers["content-length"])))
        )
        self.reply(200, {})

    def do_GET(self) -> None:
        path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)[1:]
        did, _, rest = path.partition("/")
        ops = self.ops.get(did)
        if not ops:
            return self.reply(404, {"message": "DID not registered"})
        op = ops[-1]
        if rest == "log/last":
            return self.reply(200, op)
        self.reply(
            200,
            {
                "@context": ["https://www.w3.org/ns/did/v1"],
                "id": did,
                "alsoKnownAs": op.get("alsoKnownAs", []),
                "verificationMethod": [
                    {
                        "id": f"{did}#{k}",
                        "type": "Multikey",
                        "controller": did,
                        "publicKeyMultibase": v.removeprefix("did:key:"),
                    }
                    for k, v in op.get("verificationMethods", {}).items()
                ],
                "service": [
                    {"id": f"#{k}", "type": v["type"], "serviceEndpoint": v["endpoint"]}
                    for k, v in op.get("services", {}).items()
                ],
            },
        )


class World:
    def __init__(self) -> None:
        self.dir = pathlib.Path(tempfile.mkdtemp(prefix="plyr-mod-"))
        self.procs: list[tuple[str, subprocess.Popen]] = []
        self.accounts: dict[str, dict] = {}

    def spawn(
        self,
        name: str,
        args: list,
        env: dict | None = None,
        cwd: pathlib.Path | None = None,
    ) -> subprocess.Popen:
        with open(self.dir / f"{name}.log", "ab") as log:
            p = subprocess.Popen(
                [str(a) for a in args],
                env=env,
                cwd=cwd,
                stdout=log,
                stderr=log,
                stdin=subprocess.DEVNULL,
            )
        self.procs.append((name, p))
        return p

    def start(self) -> None:
        self.plc = f"http://127.0.0.1:{port()}"
        server = http.server.ThreadingHTTPServer(
            ("127.0.0.1", int(self.plc.rsplit(":", 1)[1])), Plc
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        zp = port()
        self.pds = f"http://127.0.0.1:{zp}"
        self.spawn(
            "zds",
            [
                ZDS,
                "--host",
                "127.0.0.1",
                "--port",
                zp,
                "--jwt-secret",
                "local-test",
                "--db",
                self.dir / "zds.sqlite3",
                "--blobstore-path",
                self.dir / "blobs",
                "--public-url",
                self.pds,
                "--server-did",
                "did:web:localhost",
                "--handle-domains",
                ".test",
                "--admin-token",
                "local-test",
                "--plc-directory",
                self.plc,
            ],
            env={
                **{
                    k: v
                    for k, v in os.environ.items()
                    if not k.startswith(("ZDS_", "AWS_"))
                },
                "ZDS_ALLOW_PRIVATE_FETCH": "true",
                "ZDS_PLC_ROTATION_KEY": "11" * 32,
            },
        )
        wait(self.pds + "/xrpc/_health", "zds")
        self.database()

    def database(self) -> None:
        pgp = port()
        data = self.dir / "pg"
        subprocess.run(
            [
                PG / "initdb",
                "-D",
                data,
                "-U",
                "zig_test",
                "-A",
                "trust",
                "-E",
                "UTF8",
                "--locale=C",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        self.spawn(
            "postgres",
            [PG / "postgres", "-D", data, "-p", pgp, "-h", "127.0.0.1", "-k", self.dir],
            env={**os.environ, "LC_ALL": "C"},
        )
        self.db = f"postgresql://zig_test@127.0.0.1:{pgp}/postgres"
        for _ in range(100):
            if (
                subprocess.run(
                    [PG / "pg_isready", "-q", "-h", "127.0.0.1", "-p", str(pgp)]
                ).returncode
                == 0
            ):
                break
            time.sleep(0.1)
        # the early migrations backfill from the legacy app's table; empty is enough
        subprocess.run(
            [
                PG / "psql",
                self.db,
                "-X",
                "-q",
                "-f",
                BACKEND / "scripts/legacy_schema.sql",
            ],
            check=True,
        )
        for f in sorted((BACKEND / "migrations").glob("*.sql")):
            if "0061_add_atlas" in f.name:  # needs pgvector; nothing here reads it
                continue
            r = subprocess.run(
                [
                    PG / "psql",
                    self.db,
                    "-X",
                    "-q",
                    "-1",
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-f",
                    f,
                ],
                capture_output=True,
                text=True,
            )
            if r.returncode:
                raise SystemExit(f"migration {f.name}: {r.stderr[:400]}")

    def backend(self, operators: str, group: dict) -> None:
        ap = port()
        env = {k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "TMPDIR")}
        env |= {
            "MODE": "api",
            "PORT": str(ap),
            "TRACK_COLLECTION_NSID": "fm.plyr.dev.track",
            "LIST_COLLECTION_NSID": "fm.plyr.dev.list",
            "PROFILE_COLLECTION_NSID": "fm.plyr.dev.actor.profile",
            "LIKE_COLLECTION_NSID": "fm.plyr.dev.like",
            "INDEX_MODE": "required",
            "DATABASE_URL": self.db,
            "CORS_ALLOWED_ORIGINS": "https://next.plyr.test",
            "SPACE_SERVICE_DID": PLYR_DID,
            "SPACE_SERVICE_ENDPOINT": "https://api.plyr.test",
            "PLC_DIRECTORY_URL": self.plc,
            "MODERATION_OPERATOR_DIDS": operators,
            **group,
        }
        self.api = f"http://127.0.0.1:{ap}"
        self.spawn(
            "backend", [BACKEND / "zig-out/bin/plyr-backend"], env=env, cwd=BACKEND
        )
        wait(self.api + "/health", "backend")

    def account(self, name: str) -> str:
        status, s = call(
            self.pds + "/xrpc/com.atproto.server.createAccount",
            "POST",
            {
                "handle": f"{name}.test",
                "email": f"{name}@example.com",
                "password": "local-test-" + name,
            },
        )
        if status != 200:
            raise SystemExit(f"createAccount {name}: {status} {s}")
        self.accounts[name] = s
        return s["did"]

    def proof(self, name: str, aud: str, lxm: str) -> str:
        status, r = call(
            f"{self.pds}/xrpc/com.atproto.server.getServiceAuth?"
            + urllib.parse.urlencode({"aud": aud, "lxm": lxm}),
            headers={"authorization": "Bearer " + self.accounts[name]["accessJwt"]},
        )
        if status != 200:
            raise SystemExit(f"getServiceAuth {name}: {status} {r}")
        return r["token"]

    def queue(self, name: str, group_proof: str | None = None) -> tuple[int, str]:
        lxm = "fm.plyr.dev.moderation.getQueue"
        h = {"authorization": "Bearer " + self.proof(name, PLYR_DID, lxm)}
        if group_proof:
            h["x-group-proof"] = group_proof
        status, body = call(f"{self.api}/xrpc/{lxm}", headers=h)
        return status, body.get("error") or ("items" if "items" in body else body)

    def close(self, keep: bool = False) -> None:
        for _, p in reversed(self.procs):
            p.terminate()
        for _, p in self.procs:
            try:
                p.wait(10)
            except subprocess.TimeoutExpired:
                p.kill()
        if not keep:
            shutil.rmtree(self.dir, ignore_errors=True)


def main() -> None:
    w = World()
    ok = False
    n = 0
    try:
        w.start()
        for name in ("nate", "moderator", "member", "outsider"):
            w.account(name)
        did = {k: v["did"] for k, v in w.accounts.items()}
        hp = port()
        host = f"http://127.0.0.1:{hp}"
        host_did = f"did:web:127.0.0.1%3A{hp}"
        (w.dir / "gh").mkdir()
        henv = {
            k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "TMPDIR")
        } | {
            "PORT": str(hp),
            "PUBLIC_URL": host,
            "HANDLE_DOMAIN": ".groups.test",
            "DATA_DIR": str(w.dir / "gh"),
            "PLC_URL": w.plc,
            "DID_WEB_SCHEME": "http",
            "HOST_ADMINS": did["nate"],
            "PDS_CRAWLERS": "",
            "ACTOR_SEARCH": "plc",
            "HANDLE_RESOLVERS": w.pds,
        }

        def start_host() -> subprocess.Popen:
            p = w.spawn("group-host", [GH / "group-host"], env=henv)
            wait(host + "/xrpc/_health", "group-host")
            return p

        hostproc = start_host()
        print(
            "group-host",
            call(host + "/xrpc/_health")[1]["version"],
            "did",
            call(host + "/.well-known/did.json")[1].get("id") == host_did,
        )

        def atgrp(*args: str, actor: str = "nate", denied: bool = False) -> str:
            r = subprocess.run(
                [GH / "atgrp", *args],
                capture_output=True,
                text=True,
                stdin=subprocess.DEVNULL,
                env={
                    "PATH": os.environ["PATH"],
                    "HOME": str(w.dir),
                    "PDS_URL": w.pds,
                    "ATGRP_HOST": host,
                    "ATGRP_HOST_DID": host_did,
                    "ATGRP_AS": f"{actor}.test",
                    "ATGRP_PASSWORD": f"local-test-{actor}",
                    "PLC_URL": w.plc,
                },
            )
            if denied:
                assert r.returncode and "NotAssignable" in r.stderr, r.stderr
                return ""
            if r.returncode:
                raise SystemExit(
                    f"atgrp {' '.join(args)}: {r.stderr[:500]} {r.stdout[:300]}"
                )
            return r.stdout

        def as_person(name: str, nsid: str, body: dict) -> dict:
            s, r = call(
                f"{host}/xrpc/{nsid}",
                "POST",
                body,
                {"authorization": "Bearer " + w.proof(name, host_did, nsid)},
            )
            if s != 200:
                raise SystemExit(f"{nsid} as {name}: {s} {r}")
            return r

        made = atgrp(
            "group", "create", "mods.groups.test", "--display-name", "plyr moderators"
        )
        group = re.search(r"did:plc:[a-z2-7]{24}", made).group()
        atgrp(
            "role",
            "grant",
            group,
            "member",
            "--permissions",
            "space:org.atgrp.members?skey=self&collection=org.atgrp.membership&action=create",
            "--can-assign",
            "member",
        )
        for name in ("moderator", "member"):
            for _ in range(2):
                assert (
                    as_person(name, "org.atgrp.requestJoin", {"group": group})["status"]
                    == "pending"
                )
        atgrp("member", "assign", group, did["moderator"], "member")
        def notifications() -> str:
            return subprocess.run(
                [BACKEND.parent / "moderation-worker/zig-out/bin/fixture", "groups", "--dry-run"],
                env={
                    "PATH": os.environ["PATH"],
                    "DATABASE_URL": w.db,
                    "HERALD_PDS": w.pds,
                    "HERALD_HANDLE": "moderator.test",
                    "HERALD_APP_PASSWORD": "local-test-moderator",
                    "HERALD_DID": did["moderator"],
                    "MODERATION_GROUP_HOST": host,
                    "MODERATION_GROUP_HOST_DID": host_did,
                    "MODERATION_GROUP_DID": group,
                    "MODERATION_GROUP_URL": "https://groups.test/g/mods",
                },
                capture_output=True,
                text=True,
                check=True,
            ).stderr

        if os.environ.get("TEST_GROUP_NOTIFICATIONS"):
            preview = notifications()
            assert f"DM {did['nate']}" in preview and "asked to join" in preview, preview
            assert f"DM {did['member']}" not in preview, preview
            print("pending request reaches current moderator")
        w.backend(
            did["nate"],
            {
                "MODERATION_GROUP_HOST": host,
                "MODERATION_GROUP_HOST_DID": host_did,
                "MODERATION_GROUP_DID": group,
            },
        )

        def proof(name: str) -> str:
            return w.proof(name, host_did, METHOD)

        def check(label: str, got: object, want: object) -> None:
            nonlocal n
            n += 1
            print(("ok  " if got == want else "FAIL"), label, got)
            assert got == want

        IN, NO, DOWN = (200, "items"), (403, "Forbidden"), (503, "ServiceUnavailable")
        check("ordinary member", w.queue("moderator", proof("moderator")), IN)
        check("pending applicant", w.queue("member", proof("member")), NO)
        atgrp(
            "member",
            "assign",
            group,
            did["member"],
            "member,admin",
            actor="moderator",
            denied=True,
        )
        atgrp("member", "assign", group, did["member"], "member", actor="moderator")
        if os.environ.get("TEST_GROUP_NOTIFICATIONS"):
            assert "asked to join" not in notifications()
            print("approved request no longer announced")
        check("approved by peer", w.queue("member", proof("member")), IN)
        as_person("outsider", "org.atgrp.requestJoin", {"group": group})
        atgrp("member", "assign", group, did["outsider"], "member", actor="member")
        check(
            "new member can approve again", w.queue("outsider", proof("outsider")), IN
        )
        atgrp("member", "eject", group, did["outsider"])
        check("not a member", w.queue("outsider", proof("outsider")), NO)
        check("moderator without a proof", w.queue("moderator"), NO)
        check(
            "member using the moderator's proof",
            w.queue("member", proof("moderator")),
            NO,
        )
        elsewhere = w.proof("moderator", "did:web:elsewhere.test", METHOD)
        check("proof for another server", w.queue("moderator", elsewhere), NO)
        other = w.proof("moderator", host_did, "org.atgrp.leaveGroup")
        check("proof for another method", w.queue("moderator", other), NO)
        h, p, s = proof("moderator").split(".")
        check(
            "forged: moderator's claims, changed signature",
            w.queue(
                "moderator",
                f"{h}.{p}.{('A' if s[10] != 'A' else 'B').join([s[:10], s[11:]])}",
            ),
            NO,
        )

        def moderate(
            method: str, body: dict | None = None, query: str = ""
        ) -> tuple[int, dict]:
            nsid = "fm.plyr.dev.moderation." + method
            return call(
                f"{w.api}/xrpc/{nsid}{query}",
                "POST" if body else "GET",
                body,
                {
                    "authorization": "Bearer " + w.proof("moderator", PLYR_DID, nsid),
                    "x-group-proof": proof("moderator"),
                },
            )

        check(
            "members cannot mint keys",
            moderate("createAgentKey", {"name": "local"})[0],
            403,
        )
        decision = {"subject": did["outsider"], "action": "acknowledged"}
        check("member records a decision", moderate("emitEvent", decision)[0], 200)
        status, history = moderate("getSubject", query="?subject=" + did["outsider"])
        check("history", status, 200)
        check("verified actor", history["events"][0]["actor"], did["moderator"])
        old = proof("moderator")
        atgrp("member", "eject", group, did["moderator"])
        check(
            "member removed, next request", w.queue("moderator", proof("moderator")), NO
        )
        check(
            "member removed, reusing an unexpired proof", w.queue("moderator", old), NO
        )
        check("removed member cannot decide", moderate("emitEvent", decision)[0], 403)
        hostproc.terminate()
        hostproc.wait(40)
        check("host down, moderator", w.queue("member", proof("member")), DOWN)
        check("host down, fixed-list account", w.queue("nate"), IN)
        check("host down, not a member", w.queue("outsider", proof("outsider")), DOWN)
        start_host()
        check("host back, moderator", w.queue("member", proof("member")), IN)
        ok = True
        print(f"{n} checks passed")
    finally:
        w.close(keep=not ok)
        if not ok:
            print("logs:", w.dir)


if __name__ == "__main__":
    main()
