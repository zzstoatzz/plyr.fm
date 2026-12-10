"""next's moderation methods, called with the caller's own agent key.

The MCP server keeps no credential: each call carries the key the agent
connected with, and the api records decisions as the operator who made it.
"""

import os
from typing import Any

import httpx

KEY_PREFIX = 'plyrmod_'
KEY_LENGTH = len(KEY_PREFIX) + 64
USER_AGENT = 'plyr.fm-moderation-mcp/0.1 (+https://plyr.fm)'


def looks_like_key(token: str) -> bool:
    secret = token[len(KEY_PREFIX) :]
    return len(token) == KEY_LENGTH and token.startswith(KEY_PREFIX) and all(c in '0123456789abcdef' for c in secret)


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


class Api:
    def __init__(
        self, base: str | None = None, prefix: str | None = None, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.base = (base or os.environ.get('PLYR_API_URL', 'https://api.next.plyr.fm')).rstrip('/')
        self.prefix = prefix or os.environ.get('PLYR_NSID_PREFIX', 'fm.plyr')
        self.client = httpx.AsyncClient(
            base_url=self.base, transport=transport, timeout=20, headers={'user-agent': USER_AGENT}
        )

    async def call(
        self, key: str, method: str, *, params: dict[str, Any] | None = None, body: dict[str, Any] | None = None
    ) -> Any:
        query = {k: v for k, v in (params or {}).items() if v is not None and v != ''}
        response = await self.client.request(
            'POST' if body is not None else 'GET',
            f'/xrpc/{self.prefix}.moderation.{method}',
            params=query or None,
            json=body,
            headers={'authorization': f'Bearer {key}'},
        )
        data = response.json() if response.headers.get('content-type', '').startswith('application/json') else None
        if response.is_success:
            return data
        code = data.get('error', 'Failed') if isinstance(data, dict) else 'Failed'
        message = data.get('message', response.reason_phrase) if isinstance(data, dict) else response.reason_phrase
        raise ApiError(response.status_code, code, message)

    async def queue(self, key: str, **params: Any) -> dict[str, Any]:
        return await self.call(key, 'getQueue', params=params)

    async def history(self, key: str, subject: str) -> list[dict[str, Any]]:
        return (await self.call(key, 'getSubject', params={'subject': subject})).get('events', [])

    async def emit(
        self, key: str, subject: str, action: str, reason: str | None = None, value: str | None = None
    ) -> int:
        body: dict[str, Any] = {'subject': subject, 'action': action}
        if reason and reason.strip():
            body['reason'] = reason.strip()
        if value:
            body['value'] = value
        return (await self.call(key, 'emitEvent', body=body))['id']
