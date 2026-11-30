"""Canonical ``at://`` URI helpers for permissioned-data spaces.

A permissioned URI uses a fixed ``space`` marker after the authority DID, per
ATProto Proposal 0016:

    space:  at://<spaceDid>/space/<spaceType>/<spaceKey>
    record: at://<spaceDid>/space/<spaceType>/<spaceKey>/<authorDid>/<collection>/<rkey>

That is the form plyr stores (track records, policies, the database). Space PDSes
(zds 0.18.3, 2026-11-24) take and answer only the wire form
``at:space/<spaceDid>/<spaceType>/<spaceKey>[/<authorDid>/<collection>/<rkey>]``.
Convert at the PDS edge only: ``to_space_wire`` on the way out,
``from_space_wire`` on the way back. Mirrors next/core/src/space-address.ts.
"""

import re
from typing import Any, NamedTuple

AT_SCHEME = "at://"
SPACE_MARKER = "space"
WIRE_SCHEME = "at:space/"

_STORED = re.compile(r"^at://(did:[a-z]+:[^/?#]+)/space/([^?#]+)$")
_WIRE = re.compile(r"^at:space/(did:[a-z]+:[^/?#]+)/([^?#]+)$")
# XRPC namespaces whose `space` parameter and answers carry space addresses
SPACE_XRPC_PREFIXES = ("com.atproto.space.", "com.atproto.memberspace.")


def to_space_wire(uri: str) -> str:
    """the address a space PDS accepts, from either form"""
    match = _STORED.match(uri)
    return f"{WIRE_SCHEME}{match[1]}/{match[2]}" if match else uri


def from_space_wire(uri: str) -> str:
    """the address plyr stores, from either form"""
    match = _WIRE.match(uri)
    return f"{AT_SCHEME}{match[1]}/{SPACE_MARKER}/{match[2]}" if match else uri


def from_space_wire_deep(value: Any) -> Any:
    """a PDS answer with every space address in it back in plyr's form"""
    if isinstance(value, str):
        return from_space_wire(value)
    if isinstance(value, list):
        return [from_space_wire_deep(item) for item in value]
    if type(value) is dict:
        return {key: from_space_wire_deep(item) for key, item in value.items()}
    return value


def space_wire_args(args: dict[str, Any] | None) -> dict[str, Any] | None:
    """request params or body with its ``space`` in the PDS's form"""
    if not args or not isinstance(args.get("space"), str):
        return args
    return {**args, "space": to_space_wire(args["space"])}


def is_space_xrpc(endpoint: str) -> bool:
    return endpoint.startswith(SPACE_XRPC_PREFIXES)


class SpaceUri(NamedTuple):
    owner_did: str
    space_type: str
    skey: str


class SpaceRecordUri(NamedTuple):
    space: str
    author_did: str
    collection: str
    rkey: str


def build_space_uri(owner_did: str, space_type: str, skey: str) -> str:
    return f"{AT_SCHEME}{owner_did}/{SPACE_MARKER}/{space_type}/{skey}"


def build_record_uri(
    space_uri: str, author_did: str, collection: str, rkey: str
) -> str:
    return f"{space_uri}/{author_did}/{collection}/{rkey}"


def parse_space_uri(uri: str) -> SpaceUri:
    """Parse the canonical space portion of a permissioned ``at://`` URI.

    accepts either a bare space URI or a full record URI (extra segments ignored),
    in either the stored or the wire form.
    """
    uri = from_space_wire(uri)
    if not uri.startswith(AT_SCHEME):
        raise ValueError(f"not an at:// URI: {uri!r}")
    segments = uri[len(AT_SCHEME) :].split("/")
    if len(segments) < 4 or not all(segments[:4]) or segments[1] != SPACE_MARKER:
        raise ValueError(f"invalid permissioned space URI: {uri!r}")
    return SpaceUri(owner_did=segments[0], space_type=segments[2], skey=segments[3])


def parse_space_record_uri(uri: str) -> SpaceRecordUri:
    """Parse a full permissioned-space record URI (stored or wire form)."""
    uri = from_space_wire(uri)
    if not uri.startswith(AT_SCHEME):
        raise ValueError(f"not an at:// URI: {uri!r}")
    segments = uri[len(AT_SCHEME) :].split("/")
    if len(segments) != 7 or not all(segments) or segments[1] != SPACE_MARKER:
        raise ValueError(f"invalid permissioned record URI: {uri!r}")
    return SpaceRecordUri(
        space=build_space_uri(segments[0], segments[2], segments[3]),
        author_did=segments[4],
        collection=segments[5],
        rkey=segments[6],
    )
