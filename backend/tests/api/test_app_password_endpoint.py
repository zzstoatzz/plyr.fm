"""POST /auth/dev-token/app-password — gated JIT dev-token minting for CI.

the endpoint is doubly gated (AUTH_ALLOW_APP_PASSWORD_DEV_TOKENS + a shared
admin secret) and unauthenticated by session — the app-password in the body is
the account authorization, the admin secret keeps it from being a public oracle.
"""

from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

from backend.config import settings
from backend.main import app

URL = "/auth/dev-token/app-password"
BODY = {"identifier": "tester.example", "app_password": "pw-xxxx"}


async def _post(headers: dict | None = None) -> tuple[int, dict]:
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        r = await client.post(URL, json=BODY, headers=headers or {})
    return r.status_code, (r.json() if r.content else {})


async def test_disabled_when_flag_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", False)
    monkeypatch.setattr(settings.auth, "app_password_mint_secret", "shh")
    status, _ = await _post({"x-admin-token": "shh"})
    assert status == 404


async def test_disabled_when_secret_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", True)
    monkeypatch.setattr(settings.auth, "app_password_mint_secret", "")
    status, _ = await _post({"x-admin-token": "anything"})
    assert status == 404


async def test_missing_admin_token_forbidden(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", True)
    monkeypatch.setattr(settings.auth, "app_password_mint_secret", "shh")
    status, _ = await _post()
    assert status == 403


async def test_wrong_admin_token_forbidden(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", True)
    monkeypatch.setattr(settings.auth, "app_password_mint_secret", "shh")
    status, _ = await _post({"x-admin-token": "wrong"})
    assert status == 403


async def test_success_mints_short_lived_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", True)
    monkeypatch.setattr(settings.auth, "app_password_mint_secret", "shh")
    mint = AsyncMock(
        return_value={"token": "tok-1", "did": "did:plc:x", "handle": "tester.example"}
    )
    with (
        patch(
            "backend.api.auth.resolve_pds",
            AsyncMock(return_value="https://pds.example"),
        ),
        patch("backend.api.auth.create_app_password_session", mint),
    ):
        status, body = await _post({"x-admin-token": "shh"})

    assert status == 200
    assert body == {"token": "tok-1", "did": "did:plc:x", "handle": "tester.example"}
    # JIT tokens are short-lived so an un-revoked one still GCs quickly
    assert mint.await_args.kwargs["expires_in_days"] == 1


async def test_bad_app_password_returns_400(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend._internal.auth.app_password import AppPasswordAuthError

    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", True)
    monkeypatch.setattr(settings.auth, "app_password_mint_secret", "shh")
    with (
        patch(
            "backend.api.auth.resolve_pds",
            AsyncMock(return_value="https://pds.example"),
        ),
        patch(
            "backend.api.auth.create_app_password_session",
            AsyncMock(side_effect=AppPasswordAuthError("createSession failed: 401")),
        ),
    ):
        status, body = await _post({"x-admin-token": "shh"})

    assert status == 400
    assert "createSession failed" in body["detail"]


PLYR = "did:plc:plyrfm"


async def test_allowlisted_account_mints_without_a_secret_at_its_own_pds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """plyr's own accounts mint in any environment; the login goes to the PDS
    the DID document names, not one the caller picks."""
    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", False)
    monkeypatch.setattr(settings.auth, "app_password_mint_secret", "")
    monkeypatch.setattr(settings.auth, "app_password_dev_token_dids", f" {PLYR} ,")
    mint = AsyncMock(return_value={"token": "tok-2", "did": PLYR, "handle": "plyr.fm"})
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        with (
            patch(
                "backend._internal.auth.app_password.resolve_did",
                AsyncMock(return_value=PLYR),
            ),
            patch(
                "backend._internal.auth.app_password.resolve_did_pds",
                AsyncMock(return_value="https://pds.plyr.example"),
            ),
            patch("backend.api.auth.create_app_password_session", mint),
        ):
            r = await client.post(
                URL,
                json={
                    "identifier": "plyr.fm",
                    "app_password": "pw",
                    "pds_url": "https://evil.example",
                },
            )
    assert r.status_code == 200
    assert r.json()["did"] == PLYR
    assert mint.await_args is not None
    assert mint.await_args.kwargs["pds_url"] == "https://pds.plyr.example"
    assert mint.await_args.kwargs["expires_in_days"] == 1


async def test_other_accounts_are_not_found_before_any_login(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", False)
    monkeypatch.setattr(settings.auth, "app_password_mint_secret", "")
    monkeypatch.setattr(settings.auth, "app_password_dev_token_dids", PLYR)
    mint, fetch_doc = AsyncMock(), AsyncMock()
    with (
        patch(
            "backend._internal.auth.app_password.resolve_did",
            AsyncMock(return_value="did:web:attacker.example"),
        ),
        patch("backend._internal.auth.app_password.resolve_did_pds", fetch_doc),
        patch("backend.api.auth.create_app_password_session", mint),
    ):
        status, _ = await _post()
    assert status == 404
    # no DID document fetch for an account off the list (no did:web fetches)
    fetch_doc.assert_not_awaited()
    mint.assert_not_awaited()


async def test_unresolvable_identifier_is_not_found(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend._internal.auth.app_password import AppPasswordAuthError

    monkeypatch.setattr(settings.auth, "allow_app_password_dev_tokens", False)
    monkeypatch.setattr(settings.auth, "app_password_dev_token_dids", PLYR)
    with patch(
        "backend._internal.auth.app_password.resolve_did",
        AsyncMock(side_effect=AppPasswordAuthError("no PDS")),
    ):
        status, _ = await _post()
    assert status == 404
