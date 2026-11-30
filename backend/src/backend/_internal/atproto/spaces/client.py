"""Owner-authenticated writes and user- or app-authorized Spaces reads."""

import asyncio
import base64
import json
import logging
import time
from collections import defaultdict
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

import httpx
from atproto_crypto.consts import P256_CURVE_ORDER, P256_JWT_ALG
from atproto_crypto.did import format_did_key
from atproto_identity.did.resolver import AsyncDidResolver
from atproto_oauth.security import is_safe_url
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.ec import EllipticCurvePrivateKey
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

from backend._internal import Session as AuthSession
from backend._internal.atproto.client import make_pds_request
from backend._internal.atproto.spaces.mac import (
    ACCEPT_SIGNATURE_HEADER,
    COMMIT_MAC_TYPE,
    CURRENT_COMMIT_MAC_TYPE,
    Encapsulation,
    SpaceMacError,
    encapsulate,
    format_mac_request,
    verify_commit_mac,
)
from backend._internal.atproto.spaces.uris import (
    build_space_uri,
    from_space_wire_deep,
    parse_space_record_uri,
    parse_space_uri,
    space_wire_args,
    to_space_wire,
)
from backend._internal.auth.oauth import create_space_client_attestation
from backend.config import settings

logger = logging.getLogger(__name__)

# a credential's `exp` is authoritative; this caps how long plyr trusts one that
# doesn't carry a readable `exp`, and a safety margin keeps reads off the edge.
_CREDENTIAL_FALLBACK_TTL_SECONDS = 50 * 60
_CREDENTIAL_EXPIRY_MARGIN_SECONDS = 30


class SpaceAccessError(Exception):
    """the space owner refused a credential (AppNotPermitted, NotAMember, ...)."""


async def _resolve_did_service(did: str, fragment: str) -> str:
    """Resolve and validate the requested DID service endpoint."""
    document = await AsyncDidResolver().resolve(did)
    if document is None:
        raise ValueError(f"could not resolve DID document for {did}")

    endpoint: str | None = None
    for service in document.service or []:
        if service.id in (fragment, f"{did}{fragment}"):
            endpoint = service.service_endpoint
            break
    if endpoint is None and fragment == "#atproto_pds":
        endpoint = document.get_pds_endpoint()
    if endpoint is None:
        raise ValueError(f"no {fragment} service for {did}")
    endpoint = endpoint.rstrip("/")
    if not is_safe_url(endpoint):
        raise ValueError(f"unsafe {fragment} endpoint for {did}")
    return endpoint


async def _space_host_url(space: str) -> str:
    authority = parse_space_uri(space).owner_did
    return await _resolve_did_service(authority, "#atproto_pds")


async def _kem_key(did: str) -> str | None:
    """The account's ``#atproto_kem`` key as a did:key, if its DID doc has one."""
    document = await AsyncDidResolver().resolve(did)
    for method in (document.verification_method or []) if document else []:
        if method.id in ("#atproto_kem", f"{did}#atproto_kem"):
            if method.public_key_multibase:
                return f"did:key:{method.public_key_multibase}"
    return None


async def _repo_host_url(repo: str) -> str:
    return await _resolve_did_service(repo, "#atproto_pds")


_SIGNATURE_LABEL = "atproto-space-credential"
_SIGNATURE_INPUT = (
    '("authorization" "atproto-space-audience");tag="atproto-space-credential"'
)


def _did_key(key: EllipticCurvePrivateKey) -> str:
    compressed = key.public_key().public_bytes(
        serialization.Encoding.X962, serialization.PublicFormat.CompressedPoint
    )
    return format_did_key(P256_JWT_ALG, compressed)


def _space_signature_headers(
    token: str,
    key: EllipticCurvePrivateKey,
    *,
    audience: str,
) -> dict[str, str]:
    """sign a credential use the way ``@atproto/space`` verifies it.

    the credential is presented to the host for the ``audience`` DID, signed by
    the key it was issued to.
    """
    authorization = f"Atproto-Space-Credential {token}"
    base = "\n".join(
        [
            f'"authorization": {authorization}',
            f'"atproto-space-audience": {audience}',
            f'"@signature-params": {_SIGNATURE_INPUT}',
        ]
    )
    r, sig_s = decode_dss_signature(key.sign(base.encode(), ec.ECDSA(hashes.SHA256())))
    # compact r||s with low-S, as @atproto/crypto produces it
    sig_s = min(sig_s, P256_CURVE_ORDER - sig_s)
    signature = base64.b64encode(r.to_bytes(32, "big") + sig_s.to_bytes(32, "big"))
    return {
        "authorization": authorization,
        "atproto-space-audience": audience,
        "signature-input": f"{_SIGNATURE_LABEL}={_SIGNATURE_INPUT}",
        "signature": f"{_SIGNATURE_LABEL}=:{signature.decode()}:",
    }


async def _space_token_request(
    service_url: str,
    method: str,
    endpoint: str,
    token: str,
    key: EllipticCurvePrivateKey,
    *,
    audience: str,
    params: dict[str, Any] | None = None,
    extra_headers: dict[str, str] | None = None,
) -> httpx.Response:
    """Call a permissioned XRPC with a space credential, signed with its key."""
    url = f"{service_url}/xrpc/{endpoint}"
    if not is_safe_url(url):
        raise ValueError(f"unsafe service URL: {url}")
    headers = {
        **(extra_headers or {}),
        **_space_signature_headers(token, key, audience=audience),
    }
    async with httpx.AsyncClient(timeout=30) as http:
        return await http.request(
            method, url, headers=headers, params=space_wire_args(params)
        )


async def _request_space_credential(
    service_url: str, payload: dict[str, str]
) -> httpx.Response:
    """Ask the space host for a credential; the request itself is unsigned."""
    url = f"{service_url}/xrpc/com.atproto.space.authorizeSpaceSync"
    if not is_safe_url(url):
        raise ValueError(f"unsafe service URL: {url}")
    payload = space_wire_args(payload) or payload
    async with httpx.AsyncClient(timeout=30) as http:
        response = await http.post(url, json=payload)
        if not _xrpc_error_is(response, 404, "UnknownMethod"):
            return response
        return await http.post(
            f"{service_url}/xrpc/com.atproto.space.getSpaceCredential", json=payload
        )


def _xrpc_error_is(response: httpx.Response, status: int, name: str) -> bool:
    if response.status_code != status:
        return False
    try:
        problem = response.json()
    except ValueError:
        return False
    return isinstance(problem, dict) and problem.get("error") == name


# --- space lifecycle + record writes (owner/author, DPoP OAuth) ---------------

MEMBERSPACE_POLICY = {"$type": "com.atproto.memberspace.policy"}


async def ensure_personal_space(
    auth_session: AuthSession,
    *,
    skey: str = "self",
) -> str:
    """create (or find) the caller's artist-owned personal space; return its URI.

    The space is anchored on the authenticated DID and governed by a
    memberspace policy: reads and writes follow the member list, and the
    authority is authorized without a member grant. ``allowedApps`` is omitted
    so local/public OAuth clients can exercise the experimental feature
    without a confidential-client key.
    """
    space_type = settings.atproto.private_media_space_type
    space_uri = build_space_uri(auth_session.did, space_type, skey)
    try:
        await make_pds_request(
            auth_session,
            "POST",
            "com.atproto.space.createSpace",
            payload={
                "spaceType": space_type,
                "skey": skey,
                "policy": MEMBERSPACE_POLICY,
            },
        )
    except Exception as exc:
        if "SpaceAlreadyExists" not in str(exc):
            raise
    return space_uri


async def add_space_member(auth_session: AuthSession, *, space: str, did: str) -> None:
    """grant ``did`` read-only access to the artist's private tracks."""
    await make_pds_request(
        auth_session,
        "POST",
        "com.atproto.memberspace.putMembers",
        payload={
            "space": space,
            "members": [{"did": did, "read": True, "write": False}],
        },
        parse_response=False,
    )


async def remove_space_member(
    auth_session: AuthSession, *, space: str, did: str
) -> None:
    """take ``did`` off the member list and forget the credential this process
    minted for it. The PDS stops issuing new credentials at once; one already
    issued lasts until its host's lifetime runs out (the protocol's default is
    ten minutes)."""
    await make_pds_request(
        auth_session,
        "POST",
        "com.atproto.memberspace.removeMembers",
        payload={"space": space, "dids": [did]},
        parse_response=False,
    )
    forget_credential(did, space)


MEMBERS_PAGE_LIMIT = 100


async def list_space_members(
    auth_session: AuthSession, *, space: str, cursor: str | None = None
) -> tuple[list[str], str | None]:
    """one page of the member list (zds caps a page at 100). Authority-only."""
    params: dict[str, Any] = {"space": space, "limit": MEMBERS_PAGE_LIMIT}
    if cursor:
        params["cursor"] = cursor
    result = await make_pds_request(
        auth_session,
        "GET",
        "com.atproto.memberspace.listMembers",
        params=params,
    )
    return [m["did"] for m in result.get("members", [])], result.get("cursor")


async def create_space_record(
    auth_session: AuthSession,
    *,
    space: str,
    collection: str,
    record: dict[str, Any],
    rkey: str | None = None,
) -> tuple[str, str]:
    """write a record into the caller's permissioned repo within `space`.

    uses putRecord when an rkey is supplied (idempotent), else createRecord.
    returns (record_uri, cid).
    """
    payload: dict[str, Any] = {
        "space": space,
        "repo": auth_session.did,
        "collection": collection,
        "record": record,
    }
    if rkey:
        payload["rkey"] = rkey
        endpoint = "com.atproto.space.putRecord"
    else:
        endpoint = "com.atproto.space.createRecord"
    result = await make_pds_request(auth_session, "POST", endpoint, payload=payload)
    return result["uri"], result["cid"]


async def delete_space_record(auth_session: AuthSession, record_uri: str) -> None:
    """delete a record from its permissioned space."""
    record = parse_space_record_uri(record_uri)
    await make_pds_request(
        auth_session,
        "POST",
        "com.atproto.space.deleteRecord",
        payload={
            "space": record.space,
            "repo": record.author_did,
            "collection": record.collection,
            "rkey": record.rkey,
        },
        success_codes=(200, 201, 204),
    )


# --- credential exchange ------------------------------------------------------


@dataclass(frozen=True)
class SpaceCredential:
    token: str
    key: EllipticCurvePrivateKey
    expires_at: float


# Per-process cache. Keep the signing key and credential together: neither is
# useful without the other. Include the requesting user so an authorization
# decision made for one account is never reused for another.
_credential_cache: dict[tuple[str, str], SpaceCredential] = {}
# delegation tokens are one-use: concurrent mints for the same pair must not
# each burn one. waiters reuse what the first mint stored.
_mint_locks: defaultdict[tuple[str, str], asyncio.Lock] = defaultdict(asyncio.Lock)


def _cached_credential(cache_key: tuple[str, str]) -> SpaceCredential | None:
    if (
        cached := _credential_cache.get(cache_key)
    ) and cached.expires_at > time.monotonic():
        return cached
    return None


def forget_credential(did: str, space: str) -> None:
    """drop the cached credential plyr holds for ``did`` on ``space``, if any."""
    _credential_cache.pop((did, space), None)


# the requester's own PDS answering that it cannot or will not delegate for this
# space: no spaces support, no covering grant, or a refused request. anything
# else (network, 5xx) is a real failure and propagates.
_DELEGATION_REFUSALS = (
    "MethodNotImplemented",
    "XRPCNotSupported",
    "InsufficientScope",
    "InvalidRequest",
    "AuthMissing",
    "failed: 401",
    "failed: 403",
    "failed: 404",
)


async def _mint_credential(
    auth_session: AuthSession | None, space: str
) -> SpaceCredential:
    delegation_token: str | None = None
    if auth_session is not None:
        try:
            delegation_resp = await make_pds_request(
                auth_session,
                "GET",
                "com.atproto.space.getDelegationToken",
                params={"space": space},
            )
        except Exception as exc:
            if any(marker in str(exc) for marker in _DELEGATION_REFUSALS):
                raise SpaceAccessError(
                    f"requester's PDS did not delegate for {space}: {exc}"
                ) from exc
            raise
        delegation_token = delegation_resp["token"]

    authority = parse_space_uri(space).owner_did
    audience = f"{authority}#atproto_pds"
    key = ec.generate_private_key(ec.SECP256R1())
    payload = {
        "space": space,
        "credentialKey": _did_key(key),
    }
    if delegation_token is not None:
        payload["delegationToken"] = delegation_token
    if attestation := create_space_client_attestation(audience):
        payload["clientAttestation"] = attestation
    elif auth_session is None:
        raise SpaceAccessError("app-only Spaces reads require a confidential client")

    # Credential issuance happens on the resolved space host, which may differ
    # from both the user's PDS and each writer's repo host.
    cred_resp = await _request_space_credential(await _space_host_url(space), payload)
    if cred_resp.status_code != 200:
        body = cred_resp.text
        # the error names com.atproto.space.getSpaceCredential declares; any 403
        # is a refusal whatever the host calls it
        refused_errors = (
            "SpaceNotFound",
            "SpaceDeleted",
            "UserNotAuthorized",
            "AppNotAuthorized",
            "NotAuthorized",
            "InvalidDelegationToken",
            "InvalidClientAttestation",
        )
        if cred_resp.status_code == 403 or any(e in body for e in refused_errors):
            raise SpaceAccessError(f"space authority refused credential: {body}")
        raise Exception(f"getSpaceCredential failed: {cred_resp.status_code} {body}")
    token = cred_resp.json()["credential"]
    return SpaceCredential(
        token=token, key=key, expires_at=_credential_expires_at(token)
    )


def _jwt_exp(token: str) -> float | None:
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        exp = json.loads(base64.urlsafe_b64decode(payload)).get("exp")
    except (IndexError, ValueError, AttributeError):
        return None
    return float(exp) if isinstance(exp, int | float) else None


def _credential_expires_at(token: str) -> float:
    """monotonic deadline for trusting ``token``: its ``exp`` less a margin, or the
    fallback cap when it carries none."""
    ttl = _CREDENTIAL_FALLBACK_TTL_SECONDS
    if (exp := _jwt_exp(token)) is not None:
        ttl = min(ttl, exp - time.time() - _CREDENTIAL_EXPIRY_MARGIN_SECONDS)
    return time.monotonic() + max(ttl, 0.0)


async def get_space_credential(
    auth_session: AuthSession | None, space: str, *, force_refresh: bool = False
) -> SpaceCredential:
    """obtain a space credential for `space`, minting+caching or renewing as needed.

    ``force_refresh`` discards what this process holds before minting; a caller
    that arrives while that mint is in flight reuses its result rather than
    spending another delegation token.
    """
    cache_key = (auth_session.did if auth_session else "app", space)
    if force_refresh:
        _credential_cache.pop(cache_key, None)
    elif cached := _cached_credential(cache_key):
        return cached
    async with _mint_locks[cache_key]:
        if cached := _cached_credential(cache_key):
            return cached
        credential = await _mint_credential(auth_session, space)
        _credential_cache[cache_key] = credential
        return credential


@asynccontextmanager
async def open_space_blob(
    auth_session: AuthSession | None,
    *,
    space: str,
    repo: str,
    cid: str,
    range_header: str | None = None,
) -> AsyncIterator[httpx.Response]:
    """stream a blob through the permissioned-space path using a space credential.

    yields the upstream streaming response (status, headers, body) so the caller
    can relay Range/206 semantics. renews the credential once on a 401/InvalidToken.
    """
    pds_url = await _repo_host_url(repo)
    url = f"{pds_url}/xrpc/com.atproto.space.getBlob"
    if not is_safe_url(url):
        raise ValueError(f"unsafe PDS URL: {url}")
    params = {"space": to_space_wire(space), "repo": repo, "cid": cid}

    async with httpx.AsyncClient(timeout=httpx.Timeout(None)) as http:
        for attempt in range(2):
            credential = await get_space_credential(
                auth_session, space, force_refresh=attempt > 0
            )
            headers = _space_signature_headers(
                credential.token, credential.key, audience=repo
            )
            if range_header:
                headers["range"] = range_header
            req = http.build_request("GET", url, headers=headers, params=params)
            resp = await http.send(req, stream=True)
            if resp.status_code == 401 and attempt == 0:
                await resp.aclose()
                continue  # stale credential — renew and retry once
            try:
                yield resp
            finally:
                await resp.aclose()
            return


async def list_spaces(
    auth_session: AuthSession,
    *,
    space_type: str | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    """List permissioned spaces materialized for the authenticated user."""
    params: dict[str, Any] = {"did": auth_session.did, "limit": limit}
    if space_type:
        params["spaceType"] = space_type
    return await make_pds_request(
        auth_session,
        "GET",
        "com.atproto.space.listSpaces",
        params=params,
    )


async def _credential_read(
    auth_session: AuthSession,
    *,
    host_url: str,
    audience: str,
    endpoint: str,
    space: str,
    params: dict[str, Any],
    commit_mac_repo: str | None = None,
) -> dict[str, Any]:
    """Perform a JSON space read, renewing once when the credential is stale.

    ``audience`` is the DID whose host is being asked. With ``commit_mac_repo``,
    each request requires the author's KEM key and a verified returned commit.
    """
    kem_key = await _kem_key(commit_mac_repo) if commit_mac_repo else None
    if commit_mac_repo and not kem_key:
        raise SpaceAccessError("space repo has no verification key")

    async def request(
        credential: SpaceCredential, encapsulation: Encapsulation | None, mac_type: str
    ) -> httpx.Response:
        return await _space_token_request(
            host_url,
            "GET",
            endpoint,
            credential.token,
            credential.key,
            audience=audience,
            params=params,
            extra_headers=(
                {
                    ACCEPT_SIGNATURE_HEADER: format_mac_request(
                        encapsulation.key_share, mac_type=mac_type
                    )
                }
                if encapsulation
                else None
            ),
        )

    mac_type = CURRENT_COMMIT_MAC_TYPE
    for attempt in range(2):
        credential = await get_space_credential(
            auth_session, space, force_refresh=attempt > 0
        )
        encapsulation = encapsulate(kem_key) if kem_key else None

        response = await request(credential, encapsulation, mac_type)
        if (
            kem_key
            and mac_type == CURRENT_COMMIT_MAC_TYPE
            and _xrpc_error_is(response, 400, "InvalidSpaceMac")
        ):
            mac_type = COMMIT_MAC_TYPE
            encapsulation = encapsulate(kem_key)
            response = await request(credential, encapsulation, mac_type)
        if response.status_code == 401 and attempt == 0:
            continue
        if response.status_code != 200:
            raise SpaceAccessError(
                f"{endpoint} failed: {response.status_code} {response.text}"
            )
        body = response.json()
        if encapsulation and commit_mac_repo:
            try:
                verify_commit_mac(
                    encapsulation,
                    body.get("commit"),
                    response.headers,
                    space=space,
                    repo=commit_mac_repo,
                    mac_type=mac_type,
                )
            except SpaceMacError as exc:
                raise SpaceAccessError(f"{endpoint}: {exc}") from exc
        return from_space_wire_deep(body)
    raise SpaceAccessError(f"{endpoint} rejected renewed credential")


async def list_space_repos(
    auth_session: AuthSession,
    space: str,
    *,
    limit: int = 50,
    cursor: str | None = None,
) -> dict[str, Any]:
    """Discover the writer set for a space from its authority host.

    A full page carries ``cursor``; the final page omits it.
    """
    params: dict[str, Any] = {"space": space, "limit": limit}
    if cursor:
        params["cursor"] = cursor
    return await _credential_read(
        auth_session,
        host_url=await _space_host_url(space),
        audience=parse_space_uri(space).owner_did,
        endpoint="com.atproto.space.listWriters",
        space=space,
        params=params,
    )


async def list_space_records(
    auth_session: AuthSession,
    *,
    space: str,
    repo: str,
    collection: str | None = None,
    limit: int = 100,
    exclude_values: bool = False,
) -> dict[str, Any]:
    """Read records directly from a writer's repo host."""
    params: dict[str, Any] = {
        "space": space,
        "repo": repo,
        "limit": limit,
        "excludeValues": exclude_values,
    }
    if collection:
        params["collection"] = collection
    return await _credential_read(
        auth_session,
        host_url=await _repo_host_url(repo),
        audience=repo,
        endpoint="com.atproto.space.listRecords",
        space=space,
        params=params,
    )


async def list_space_repo_ops(
    auth_session: AuthSession,
    *,
    space: str,
    repo: str,
    since: str | None = None,
    limit: int = 500,
    cursor: str | None = None,
) -> dict[str, Any]:
    """Pull incremental operations directly from a writer's repo host.

    Every page carries a MAC-verified commit; a full page also carries ``cursor``.
    ``cursor`` takes precedence over ``since`` when both are sent.
    """
    params: dict[str, Any] = {"space": space, "repo": repo, "limit": limit}
    if since:
        params["since"] = since
    if cursor:
        params["cursor"] = cursor
    return await _credential_read(
        auth_session,
        host_url=await _repo_host_url(repo),
        audience=repo,
        endpoint="com.atproto.space.listRepoOps",
        space=space,
        params=params,
        commit_mac_repo=repo,
    )
