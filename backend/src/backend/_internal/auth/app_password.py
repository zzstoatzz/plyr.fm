"""Browserless developer-token minting via an atproto app-password.

The normal developer-token path (`/auth/developer-token/start` → browser OAuth
consent → `/auth/callback`) hard-requires a browser redirect. For CI / test
accounts we instead log in with `com.atproto.server.createSession` (identifier +
app-password) and wrap the returned bearer JWTs into a developer-token session
the PDS write path can use. Gated OFF by default; enable only in dev/staging.
"""

import logging
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from atproto_oauth.security import is_safe_url

from backend._internal.auth.session import create_session
from backend.config import settings

logger = logging.getLogger(__name__)

# app-password refresh tokens on reference PDSes last ~90 days and rotate on
# use; cap the session to match so it never outlives its refresh token.
APP_PASSWORD_REFRESH_DAYS = 90


class AppPasswordAuthError(Exception):
    """raised when app-password minting is disabled or the PDS login fails."""


async def resolve_pds(handle: str) -> str:
    """resolve a handle to its PDS service endpoint via its DID document.

    lets callers pass just a handle (createSession needs the account's PDS). the
    resolved endpoint is is_safe_url-checked before use so a hostile handle
    cannot point the login at a private address.
    """
    _, pds = await resolve_account(handle)
    return pds


async def resolve_did(identifier: str) -> str:
    """a DID as given, or a handle resolved through the bsky AppView."""
    if identifier.startswith("did:"):
        return identifier
    async with httpx.AsyncClient(timeout=15) as http:
        r = await http.get(
            "https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle",
            params={"handle": identifier},
        )
        r.raise_for_status()
        return r.json()["did"]


async def resolve_did_pds(did: str) -> str:
    """the PDS endpoint in a DID's document, is_safe_url-checked."""
    async with httpx.AsyncClient(timeout=15) as http:
        if did.startswith("did:web:"):
            domain = did.removeprefix("did:web:").replace(":", "/")
            doc = (await http.get(f"https://{domain}/.well-known/did.json")).json()
        else:
            doc = (await http.get(f"https://plc.directory/{did}")).json()
    for svc in doc.get("service", []):
        if svc.get("id", "").endswith("atproto_pds"):
            endpoint = svc["serviceEndpoint"]
            if not is_safe_url(endpoint):
                raise AppPasswordAuthError(f"unsafe PDS endpoint for {did}")
            return endpoint
    raise AppPasswordAuthError(f"no PDS service endpoint in DID document for {did}")


async def resolve_account(identifier: str) -> tuple[str, str]:
    """resolve a handle or DID to `(did, pds endpoint)` via its DID document."""
    did = await resolve_did(identifier)
    return did, await resolve_did_pds(did)


async def resolve_allowlisted_pds(identifier: str) -> str | None:
    """the PDS of an account in ``AUTH_APP_PASSWORD_DEV_TOKEN_DIDS``, else None.

    resolves before any login, so an unknown or other account looks the same
    as an unresolvable one (no credential oracle).
    """
    try:
        did = await resolve_did(identifier)
        # check the allowlist before fetching any DID document, so a caller
        # can't make the server fetch a did:web URL of its choosing
        if did not in settings.auth.app_password_dev_token_did_set:
            return None
        return await resolve_did_pds(did)
    except (AppPasswordAuthError, httpx.HTTPError, KeyError, ValueError):
        return None


async def create_app_password_session(
    identifier: str,
    app_password: str,
    pds_url: str,
    *,
    token_name: str | None = None,
    expires_in_days: int = APP_PASSWORD_REFRESH_DAYS,
) -> dict[str, str]:
    """mint a developer-token session from an atproto app-password.

    logs in to `pds_url` via `com.atproto.server.createSession` and persists the
    bearer session as an `is_developer_token` row the write path recognizes by
    its `auth_type: "app_password"` discriminator.

    returns `{"token": session_id, "did": did, "handle": handle}`.

    raises AppPasswordAuthError when disabled by config or the PDS rejects login.
    """
    allowlisted = settings.auth.app_password_dev_token_did_set
    if not settings.auth.allow_app_password_dev_tokens and not allowlisted:
        raise AppPasswordAuthError(
            "app-password developer tokens are disabled "
            "(set AUTH_ALLOW_APP_PASSWORD_DEV_TOKENS=true in dev/staging only)"
        )

    base = pds_url.rstrip("/")
    if not is_safe_url(base):
        raise AppPasswordAuthError(f"unsafe PDS url: {base}")
    async with httpx.AsyncClient(timeout=30) as http:
        resp = await http.post(
            f"{base}/xrpc/com.atproto.server.createSession",
            json={"identifier": identifier, "password": app_password},
        )
    if resp.status_code != 200:
        raise AppPasswordAuthError(
            f"createSession failed for {identifier}: "
            f"{resp.status_code} {resp.text or '<empty body>'}"
        )

    body = resp.json()
    did = body["did"]
    # with open minting off, only an allowlisted account may become a token
    if not settings.auth.allow_app_password_dev_tokens and did not in allowlisted:
        raise AppPasswordAuthError(f"{did} may not mint app-password tokens")
    handle = body.get("handle", identifier)
    now = datetime.now(UTC)

    oauth_session: dict[str, Any] = {
        "auth_type": "app_password",
        "did": did,
        "handle": handle,
        "pds_url": base,
        "access_token": body["accessJwt"],
        "refresh_token": body["refreshJwt"],
        # explicit so create_session's OAuth-lifetime defaults don't apply
        "refresh_token_expires_at": (
            now + timedelta(days=APP_PASSWORD_REFRESH_DAYS)
        ).isoformat(),
    }

    session_id = await create_session(
        did=did,
        handle=handle,
        oauth_session=oauth_session,
        expires_in_days=expires_in_days,
        is_developer_token=True,
        token_name=token_name,
    )
    logger.info("minted app-password developer token for %s (%s)", handle, did)
    return {"token": session_id, "did": did, "handle": handle}


class MintRefusedError(Exception):
    """the caller may not mint here; ``status_code`` is what the endpoint says."""

    def __init__(self, status_code: int) -> None:
        self.status_code = status_code
        super().__init__("forbidden" if status_code == 403 else "not found")


async def authorize_mint(
    identifier: str, pds_url: str | None, admin_token: str | None
) -> str | None:
    """the PDS an app-password mint may log in at (None = resolve it), or refuse.

    any account with BOTH ``AUTH_ALLOW_APP_PASSWORD_DEV_TOKENS`` and a matching
    ``AUTH_APP_PASSWORD_MINT_SECRET`` (dev/staging test accounts; the secret
    keeps it from being a public credential oracle), or plyr's own accounts in
    ``AUTH_APP_PASSWORD_DEV_TOKEN_DIDS`` in any environment, at their own PDS.
    with the feature off the endpoint answers not found.
    """
    secret = settings.auth.app_password_mint_secret
    open_minting = settings.auth.allow_app_password_dev_tokens and bool(secret)
    if open_minting and admin_token:
        if not secrets.compare_digest(admin_token, secret):
            raise MintRefusedError(403)
        return pds_url
    if settings.auth.app_password_dev_token_did_set:
        if pds := await resolve_allowlisted_pds(identifier):
            return pds
        raise MintRefusedError(404)
    raise MintRefusedError(403 if open_minting else 404)
