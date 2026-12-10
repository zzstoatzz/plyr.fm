"""The MCP server moderators connect their agents to.

Modeled on fastmcp's triage: the written rules close the obvious cases on
their own, and what reaches a person is what needs judgment, each with one
line on what to decide. `brief` is where an agent starts.

Auth: the agent connects with an agent key its operator made on
next.plyr.fm/moderation while signed in. The server keeps no credential of
its own; each call passes the caller's key to the api, which records every
decision as that operator, noting the key's name.
"""

import os
import time
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.server.auth import AccessToken, TokenVerifier
from fastmcp.server.dependencies import get_access_token
from pydantic import Field
from starlette.requests import Request
from starlette.responses import PlainTextResponse

from . import rules as written
from .api import Api, ApiError, looks_like_key

SITE = os.environ.get('PLYR_SITE_URL', 'https://next.plyr.fm').rstrip('/')
DECISIONS = {'nothing_wrong': 'acknowledged', 'allow': 'override_allow', 'keep_off_feeds': 'override_exclude'}
LABELS = {'copyright-violation', 'sexual', 'porn', 'ai'}
REASONS = written.REASONS
KEY_CHECK_SECONDS = 60

INSTRUCTIONS = """\
plyr.fm's moderation queue. Start with `brief`: what is waiting for a person,
what the written rules would do if they were switched on, and what the rules
decided since you last looked. Open anything with `item` before deciding it.

The rules (`rules`) close the obvious cases themselves and say which rule did,
so a person only sees judgment calls. Every decision you record is recorded as
the moderator whose agent key you hold. A note on `allow` or `keep_off_feeds`
is posted publicly by @moderation.plyr.fm as the reason: write it for anyone
to read, with no personal details. Anything can be undone with `undo`.
When you aren't sure, leave the item waiting and say what you'd need to know.
"""


class AgentKeyVerifier(TokenVerifier):
    """Accepts a key the api accepts; checks it again at most once a minute."""

    def __init__(self, api: Api) -> None:
        super().__init__()
        self.api = api
        self.checked: dict[str, float] = {}

    async def verify_token(self, token: str) -> AccessToken | None:
        if not looks_like_key(token):
            return None
        now = time.monotonic()
        checked = self.checked.get(token)
        if checked is None or now - checked > KEY_CHECK_SECONDS:
            try:
                await self.api.queue(token, limit=1)
            except ApiError:
                self.checked.pop(token, None)
                return None
            self.checked[token] = now
        return AccessToken(token=token, client_id='plyr-agent-key', scopes=[])


def review_url(subject: str) -> str:
    return f'{SITE}/moderation?item={quote(subject, safe="")}'


def _when(ms: int | None) -> str | None:
    return datetime.fromtimestamp(ms / 1000, UTC).isoformat(timespec='minutes') if ms else None


def why(item: dict[str, Any]) -> str:
    """One line on why it's in the queue, as the queue page says it."""
    w = item.get('why') or {}
    first = (w.get('reason') or '').strip().split('\n')[0].strip()
    if w.get('action') == 'reported':
        label = REASONS.get(w.get('reasonType') or 'other', 'something else')
        return f'reported for {label}' + (f': "{first}"' if first else '')
    if w.get('actor') == 'scan:cover':
        return f'cover check: {first}' if first else 'the cover check flagged it'
    if w.get('action') == 'flagged_by_scan':
        return f'sounds like {first}' if first else 'matched a recording'
    return first or 'flagged automatically'


def summary(item: dict[str, Any]) -> dict[str, Any]:
    owner = item.get('owner') or {}
    out: dict[str, Any] = {
        'subject': item['subject'],
        'title': item.get('trackTitle')
        or ('an account' if item['subject'].startswith('did:') else 'something deleted'),
        'by': owner.get('displayName') or owner.get('handle'),
        'owner': owner.get('did') or item.get('trackOwner'),
        'why': why(item),
        'reported': bool(item.get('reported')),
        'opened': _when(item.get('openedAt')),
        'link': review_url(item['subject']),
    }
    if item.get('openCount', 1) > 1:
        out['times'] = item['openCount']
    if item.get('decision'):
        out['currently'] = 'allowed' if item['decision'] == 'allow' else 'kept off feeds'
    if rule := item.get('rule'):
        out['rule'] = {k: rule[k] for k in ('rule', 'verdict', 'mode', 'note')}
    if item.get('closedAction'):
        out['closed'] = {
            'as': item['closedAction'],
            'by': item.get('closedBy'),
            'via': item.get('closedVia'),
            'at': _when(item.get('closedAt')),
        }
    return out


def key() -> str:
    token = get_access_token()
    if token is None:
        raise ToolError('connect with an agent key from next.plyr.fm/moderation')
    return token.token


def build(api: Api | None = None) -> FastMCP:
    api = api or Api()
    mcp = FastMCP('plyr-moderation', instructions=INSTRUCTIONS, auth=AgentKeyVerifier(api))

    async def call(coro):
        try:
            return await coro
        except ApiError as error:
            raise ToolError(f'{error.code}: {error}') from error

    async def everything(state: str, limit: int = 200, **params: Any) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        cursor = None
        while len(items) < limit:
            page = await call(
                api.queue(key(), state=state, limit=min(100, limit - len(items)), cursor=cursor, **params)
            )
            items += page.get('items', [])
            cursor = page.get('cursor')
            if not cursor:
                break
        return items

    async def find(subject: str) -> tuple[dict[str, Any] | None, str | None]:
        for state in ('waiting', 'done'):
            found = (await call(api.queue(key(), state=state, subject=subject, limit=1))).get('items', [])
            if found:
                return found[0], state
        return None, None

    @mcp.custom_route('/health', methods=['GET'])
    async def health(request: Request) -> PlainTextResponse:
        return PlainTextResponse('ok')

    @mcp.tool(annotations={'readOnlyHint': True})
    async def brief(
        since_hours: Annotated[
            int, Field(ge=1, le=24 * 14, description='how far back to report what the rules decided')
        ] = 24,
    ) -> dict[str, Any]:
        """What needs a person now, what the rules would do in dry run, and what they decided lately."""
        waiting = await everything('waiting')
        needs_you, would = [], []
        for item in waiting:
            rule = item.get('rule')
            (would if rule and rule['mode'] == 'dry_run' else needs_you).append(summary(item))
        cutoff = (datetime.now(UTC) - timedelta(hours=since_hours)).timestamp() * 1000
        done = await everything('done', limit=100)
        by_rules = [
            summary(i)
            for i in done
            if (i.get('closedBy') or '').startswith('rule:') and (i.get('closedAt') or 0) >= cutoff
        ]
        return {
            'waiting': len(waiting),
            'needs_you': needs_you,
            'rules_would': would,
            'rules_decided': by_rules,
            'queue': f'{SITE}/moderation',
        }

    @mcp.tool(annotations={'readOnlyHint': True})
    async def queue(
        state: Literal['waiting', 'done'] = 'waiting',
        source: Literal['all', 'reports', 'automatic'] = 'all',
        owner: Annotated[str | None, Field(description="an account's DID: only its own items")] = None,
        limit: Annotated[int, Field(ge=1, le=100)] = 25,
        cursor: str | None = None,
    ) -> dict[str, Any]:
        """List the queue: waiting oldest first, done newest first."""
        page = await call(
            api.queue(
                key(),
                state=state,
                source=source if state == 'waiting' else 'all',
                owner=owner,
                limit=limit,
                cursor=cursor,
            )
        )
        out: dict[str, Any] = {'items': [summary(i) for i in page.get('items', [])], 'cursor': page.get('cursor')}
        if page.get('counts'):
            out['counts'] = page['counts']
        return out

    @mcp.tool(annotations={'readOnlyHint': True})
    async def item(subject: Annotated[str, Field(description='the AT URI or DID from the queue')]) -> dict[str, Any]:
        """One item in full: why it's here, everything that happened to it, and the rest of its account's items."""
        found, state = await find(subject)
        history = await call(api.history(key(), subject))
        out: dict[str, Any] = {
            'state': state,
            'history': [
                {
                    k: v
                    for k, v in {
                        'what': e['action'],
                        'by': e['actor'],
                        'via': e.get('via'),
                        'reason': e.get('reasonType'),
                        'note': e.get('reason'),
                        'label': e.get('labelValue'),
                        'at': _when(e.get('createdAt')),
                    }.items()
                    if v is not None
                }
                for e in history
            ],
        }
        if found:
            out |= summary(found)
            out['why_in_full'] = (found.get('why') or {}).get('reason')
            owner = (found.get('owner') or {}).get('did') or found.get('trackOwner')
            if owner:
                others = (await call(api.queue(key(), state='waiting', owner=owner, limit=20))).get('items', [])
                decided = (await call(api.queue(key(), state='done', owner=owner, limit=20))).get('items', [])
                out['same_account'] = {
                    'waiting': [summary(i) for i in others if i['subject'] != subject],
                    'decided': [summary(i) for i in decided if i['subject'] != subject],
                }
        return out

    @mcp.tool
    async def decide(
        subject: str,
        decision: Annotated[
            Literal['nothing_wrong', 'allow', 'keep_off_feeds'],
            Field(
                description=(
                    'nothing_wrong closes it and changes nothing; allow keeps a track, album or playlist in feeds '
                    'even if a copyright match would hide it; keep_off_feeds takes it out of home, search and radio '
                    '(its page and link keep working)'
                )
            ),
        ],
        note: Annotated[
            str | None, Field(max_length=2000, description='posted publicly for allow and keep_off_feeds')
        ] = None,
    ) -> dict[str, Any]:
        """Decide a waiting item, as the moderator whose key this is."""
        entry = await call(api.emit(key(), subject, DECISIONS[decision], note))
        return {'recorded': entry, 'link': review_url(subject)}

    @mcp.tool
    async def label(
        subject: str,
        value: Annotated[str, Field(description='copyright-violation, sexual or porn on a track; ai on an account')],
        remove: bool = False,
        note: str | None = None,
    ) -> dict[str, Any]:
        """Apply or remove one of plyr.fm's labels. Labels are public and can hide things across apps."""
        if value not in LABELS:
            raise ToolError(f'labels are {", ".join(sorted(LABELS))}')
        entry = await call(api.emit(key(), subject, 'label_negated' if remove else 'label_applied', note, value))
        return {'recorded': entry}

    @mcp.tool
    async def undo(subject: str, note: str | None = None) -> dict[str, Any]:
        """Take back a decision: lifts allow or keep off feeds, and puts a closed item back in the queue."""
        found, state = await find(subject)
        if not found:
            raise ToolError("that isn't in the queue")
        done = []
        if found.get('decision'):
            done.append(await call(api.emit(key(), subject, 'override_clear', note)))
        if state == 'done':
            done.append(await call(api.emit(key(), subject, 'reopened', note)))
        if not done:
            raise ToolError('nothing to undo: it is waiting and has no decision on it')
        return {'recorded': done, 'link': review_url(subject)}

    @mcp.tool(annotations={'readOnlyHint': True})
    def rules() -> list[dict[str, str]]:
        """The written rules, in the order they're checked, and whether each is on, a dry run, or off."""
        return [{'name': r.name, 'when': r.when, 'do': r.do, 'mode': r.mode} for r in written.load()]

    return mcp


def serve() -> None:
    build().run(transport='http', host='0.0.0.0', port=int(os.environ.get('PORT', '8080')), stateless_http=True)
