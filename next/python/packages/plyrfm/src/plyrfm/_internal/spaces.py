"""Owner-scoped Spaces XRPC. Only the transport sees wire addresses."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

import httpx
from atproto_oauth import AsyncOAuthSession, OAuthSession

from plyrfm._internal.core import NSID, AuthRequired, Op, PlyrError, check
from plyrfm._internal.ops import TRACK

SPACE_TYPE = f"{NSID}.privateMedia"
READ_SCOPE = f"atproto space:{SPACE_TYPE}?authority=self&skey=self&collection={TRACK}&action=read"
WRITE_SCOPE = READ_SCOPE + "&action=create&manage=create blob:audio/* blob:image/*"
POLICY = {
    "$type": "com.atproto.memberspace.policy",
    "publicRead": False,
    "publicWrite": False,
    "publishPolicy": False,
    "publishMembers": False,
}


class InvalidSpace(PlyrError):
    def __init__(self, message: str) -> None:
        super().__init__(0, "InvalidSpace", message)


@dataclass(frozen=True)
class Space:
    owner: str
    pds: str

    @classmethod
    def for_session(cls, session: OAuthSession | AsyncOAuthSession | None) -> Space:
        if session is None:
            raise AuthRequired(
                "private tracks need OAuth. use authorize() or pass an OAuth session. app passwords cannot access Spaces"
            )
        endpoint = httpx.URL(session.pds_endpoint)
        if (
            endpoint.scheme != "https"
            or not endpoint.host
            or endpoint.userinfo
            or endpoint.query
            or endpoint.fragment
        ):
            raise InvalidSpace("expected an HTTPS PDS")
        if not re.fullmatch(r"did:(plc|web):[a-zA-Z0-9.:%_-]+", session.did):
            raise InvalidSpace("invalid owner DID")
        return cls(session.did, str(endpoint).rstrip("/"))

    @property
    def wire(self) -> str:
        return f"at:space/{self.owner}/{SPACE_TYPE}/self"

    def uri(self, key: str, *, wire: bool = False) -> str:
        if not re.fullmatch(r"[a-zA-Z0-9._~:-]{1,512}", key) or key in {".", ".."}:
            raise InvalidSpace("invalid record key")
        base = self.wire if wire else f"at://{self.owner}/space/{SPACE_TYPE}/self"
        return f"{base}/{self.owner}/{TRACK}/{key}"

    @property
    def repo(self) -> dict[str, str]:
        return {"space": self.wire, "repo": self.owner, "collection": TRACK}

    def xrpc(
        self,
        name: str,
        *,
        query: dict[str, Any] | None = None,
        body: dict[str, Any] | None = None,
        data: bytes | None = None,
        mime: str | None = None,
    ) -> Op[dict[str, Any]]:
        url = f"{self.pds}/xrpc/com.atproto.{name}"
        response = yield httpx.Request(
            "GET" if query is not None else "POST",
            url,
            params=query,
            json=body,
            content=data,
            headers={"content-type": mime} if mime else {},
        )
        if response.status_code in (401, 403):
            raise AuthRequired(f"the PDS denied {name}. authorize this account for private tracks")
        try:
            result = check(response)
        except (ValueError, AttributeError) as exc:
            raise InvalidSpace(f"invalid response to {name}") from exc
        if not isinstance(result, dict):
            raise InvalidSpace(f"expected an object from {name}")
        return result

    def verify(self, *, create: bool = False) -> Op[bool]:
        try:
            result = yield from self.xrpc("space.getSpace", query={"space": self.wire})
        except PlyrError as exc:
            if exc.error != "SpaceNotFound":
                raise
            if not create:
                return False
            try:
                yield from self.xrpc(
                    "space.createSpace",
                    body={"spaceType": SPACE_TYPE, "skey": "self", "policy": POLICY},
                )
            except PlyrError as race:
                if race.error != "SpaceAlreadyExists":
                    raise
            result = yield from self.xrpc("space.getSpace", query={"space": self.wire})
        policy = result.get("policy")
        if (
            result.get("space") != self.wire
            or not isinstance(policy, dict)
            or policy.keys() != POLICY.keys()
            or any(type(policy[k]) is not type(v) or policy[k] != v for k, v in POLICY.items())
        ):
            raise InvalidSpace("the PDS did not confirm the private media policy")
        roster = yield from self.xrpc(
            "memberspace.listMembers", query={"space": self.wire, "limit": 1}
        )
        if roster.get("members") != [] or "cursor" in roster:
            raise InvalidSpace("could not confirm an owner-only space")
        return True
