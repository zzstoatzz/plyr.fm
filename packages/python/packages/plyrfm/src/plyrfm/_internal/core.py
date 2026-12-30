"""the protocol logic, written once for the sync and async clients.

every operation is a generator that yields `httpx.Request`s and receives
`httpx.Response`s (sans-io); `PlyrClient` and `AsyncPlyrClient` only differ
in how they send them.

reads go to the plyr.fm appview's public XRPC methods. writes go straight to
your own PDS, signed in with an app password: plyr.fm's appview never writes
records for anyone, it picks them up from the network.
"""

from __future__ import annotations

from collections.abc import Generator
from dataclasses import dataclass
from typing import Any, TypeVar

import httpx

from plyrfm._internal.config import Settings
from plyrfm._internal.types import Session

T = TypeVar("T")
Op = Generator[httpx.Request, httpx.Response, T]

NSID = "fm.plyr"

# a request extension: seconds the client sleeps before sending it
WAIT = "plyrfm.wait"


class PlyrError(Exception):
    """an error answer from plyr.fm or your PDS."""

    def __init__(self, status: int, error: str, message: str) -> None:
        self.status = status
        self.error = error
        self.message = message
        super().__init__(f"{error}: {message}" if message else error)


class NotFound(PlyrError):
    pass


class AuthRequired(PlyrError):
    def __init__(self, message: str) -> None:
        super().__init__(401, "AuthRequired", message)


def check(response: httpx.Response) -> Any:
    """the JSON body of a good answer; raise PlyrError for anything else."""
    if response.is_success:
        if not response.content:
            return None
        if "json" in response.headers.get("content-type", ""):
            return response.json()
        return response.content
    error, message = f"HTTP {response.status_code}", ""
    try:
        body = response.json()
        error = body.get("error") or error
        message = body.get("message") or ""
    except ValueError:
        message = response.text[:200]
    if response.status_code == 404 or error in ("NotFound", "RecordNotFound"):
        raise NotFound(response.status_code, error, message)
    raise PlyrError(response.status_code, error, message)


@dataclass
class _Session:
    did: str
    handle: str
    pds: str
    access: str
    refresh: str


class Core:
    def __init__(self, settings: Settings, user_agent: str) -> None:
        self.settings = settings
        self.api = settings.api_url.rstrip("/")
        self.headers = {"user-agent": user_agent}
        self._session: _Session | None = None

    # -- reads -----------------------------------------------------------

    def query(self, name: str, params: dict[str, Any] | None = None) -> Op[Any]:
        """GET one of the appview's fm.plyr.unspecced.* methods."""
        clean = {k: v for k, v in (params or {}).items() if v is not None and v != []}
        response = yield httpx.Request(
            "GET",
            f"{self.api}/xrpc/{NSID}.unspecced.{name}",
            params=clean,
            headers=self.headers,
        )
        return check(response)

    def fetch(self, url: str) -> Op[httpx.Response]:
        response = yield httpx.Request("GET", url, headers=self.headers)
        if not response.is_success:
            check(response)
        return response

    # -- identity --------------------------------------------------------

    def resolve_did(self, actor: str) -> Op[str]:
        """a handle (or DID) to its DID."""
        if actor.startswith("did:"):
            return actor
        handle = actor.removeprefix("@")
        try:
            response = yield httpx.Request(
                "GET", f"https://{handle}/.well-known/atproto-did", headers=self.headers
            )
            did = response.text.strip() if response.is_success else ""
            if did.startswith("did:"):
                return did
        except httpx.HTTPError:
            pass
        artist = yield from self.query("getArtist", {"actor": handle})
        return artist["did"]

    def resolve_pds(self, did: str) -> Op[str]:
        if did.startswith("did:plc:"):
            url = f"{self.settings.plc_url.rstrip('/')}/{did}"
        elif did.startswith("did:web:"):
            url = f"https://{did.removeprefix('did:web:')}/.well-known/did.json"
        else:
            msg = f"unsupported DID method: {did}"
            raise ValueError(msg)
        response = yield httpx.Request("GET", url, headers=self.headers)
        doc = check(response)
        for service in doc.get("service", []):
            if service.get("id", "").endswith("#atproto_pds"):
                return service["serviceEndpoint"].rstrip("/")
        msg = f"no PDS listed for {did}"
        raise ValueError(msg)

    # -- your PDS --------------------------------------------------------

    @property
    def signed_in(self) -> bool:
        return self._session is not None

    def has_credentials(self) -> bool:
        return bool(self.settings.handle and self.settings.app_password)

    def login(self) -> Op[Session]:
        if self._session:
            s = self._session
            return Session(did=s.did, handle=s.handle, pds=s.pds)
        handle, password = self.settings.handle, self.settings.app_password
        if not handle or not password:
            raise AuthRequired(
                "set PLYR_HANDLE and PLYR_APP_PASSWORD (an app password from your "
                "PDS's settings) to write to your account"
            )
        if self.settings.pds_url:
            pds = self.settings.pds_url.rstrip("/")
        else:
            did = yield from self.resolve_did(handle)
            pds = yield from self.resolve_pds(did)
        response = yield httpx.Request(
            "POST",
            f"{pds}/xrpc/com.atproto.server.createSession",
            json={"identifier": handle, "password": password.get_secret_value()},
            headers=self.headers,
        )
        body = check(response)
        self._session = _Session(
            did=body["did"],
            handle=body.get("handle", handle),
            pds=pds,
            access=body["accessJwt"],
            refresh=body["refreshJwt"],
        )
        return Session(did=body["did"], handle=self._session.handle, pds=pds)

    def _refresh(self) -> Op[None]:
        assert self._session
        response = yield httpx.Request(
            "POST",
            f"{self._session.pds}/xrpc/com.atproto.server.refreshSession",
            headers={**self.headers, "authorization": f"Bearer {self._session.refresh}"},
        )
        body = check(response)
        self._session.access = body["accessJwt"]
        self._session.refresh = body["refreshJwt"]

    def repo(
        self,
        method: str,
        nsid: str,
        *,
        params: dict[str, Any] | None = None,
        json: dict[str, Any] | None = None,
        content: bytes | None = None,
        content_type: str | None = None,
    ) -> Op[Any]:
        """call your PDS as you, refreshing the session once if it expired."""
        yield from self.login()
        assert self._session
        for attempt in range(2):
            headers = {
                **self.headers,
                "authorization": f"Bearer {self._session.access}",
            }
            if content_type:
                headers["content-type"] = content_type
            response = yield httpx.Request(
                method,
                f"{self._session.pds}/xrpc/{nsid}",
                params=params,
                json=json,
                content=content,
                headers=headers,
            )
            if attempt == 0 and response.status_code == 400:
                try:
                    expired = response.json().get("error") == "ExpiredToken"
                except ValueError:
                    expired = False
                if expired:
                    yield from self._refresh()
                    continue
            return check(response)
        raise AssertionError("unreachable")

    @property
    def did(self) -> str:
        assert self._session
        return self._session.did

    @property
    def handle(self) -> str:
        assert self._session
        return self._session.handle
