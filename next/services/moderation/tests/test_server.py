"""The MCP server over real HTTP, against a fake api that keeps state in memory."""

import json
import socket
import threading
import time

import httpx
import pytest
import uvicorn
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from fastmcp.exceptions import ToolError

from plyr_moderation.api import Api
from plyr_moderation.server import build

KEY = 'plyrmod_' + 'ab' * 32
TRACK = 'at://did:plc:kualta/fm.plyr.track/copy'
OWN = 'at://did:plc:bouly/fm.plyr.track/own'
PART = 'at://did:plc:ibloud/fm.plyr.track/part'


class FakeApi:
    def __init__(self) -> None:
        self.events: list[dict] = []
        self.waiting = {
            TRACK: {
                'subject': TRACK,
                'trackTitle': 'rises the moon',
                'owner': {'did': 'did:plc:kualta', 'handle': 'kualta.dev', 'displayName': 'kualta'},
                'why': {
                    'action': 'flagged_by_scan',
                    'actor': 'scan:audd',
                    'reason': 'liana flores - rises the moon (0:00-2:48)',
                },
                'openedAt': 1764000000000,
                'openCount': 1,
                'rule': {
                    'rule': 'full_copy',
                    'verdict': 'override_exclude',
                    'mode': 'dry_run',
                    'note': "it's a copy",
                    'createdAt': 1,
                },
            },
            PART: {
                'subject': PART,
                'trackTitle': '50 Ways',
                'owner': {'did': 'did:plc:ibloud'},
                'reported': True,
                'why': {
                    'action': 'reported',
                    'actor': 'did:plc:r',
                    'reasonType': 'copyright',
                    'reason': 'kid cudi sample',
                },
                'openedAt': 1764000000000,
                'openCount': 2,
                'rule': {
                    'rule': 'none',
                    'verdict': 'hand_off',
                    'mode': 'on',
                    'note': 'reported for ...',
                    'createdAt': 1,
                },
            },
        }
        self.done = {
            OWN: {
                'subject': OWN,
                'trackTitle': 'Ihr Hirten',
                'owner': {'did': 'did:plc:bouly'},
                'closedAction': 'acknowledged',
                'closedBy': 'rule:own_work',
                'closedAt': int(time.time() * 1000),
                'openedAt': 1,
                'why': {'action': 'flagged_by_scan', 'actor': 'scan:audd'},
            },
        }

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.headers.get('authorization') != f'Bearer {KEY}':
            return httpx.Response(401, json={'error': 'AuthenticationRequired', 'message': 'revoked'})
        method = request.url.path.rsplit('.', 1)[-1]
        q = request.url.params
        if method == 'getQueue':
            pool = self.waiting if q.get('state', 'waiting') == 'waiting' else self.done
            items = [
                i
                for i in pool.values()
                if (not q.get('subject') or i['subject'] == q['subject'])
                and (not q.get('owner') or i['owner']['did'] == q['owner'])
            ]
            return httpx.Response(200, json={'items': items[: int(q.get('limit', 50))]})
        if method == 'getSubject':
            return httpx.Response(200, json={'events': [e for e in self.events if e['subject'] == q['subject']]})
        if method == 'emitEvent':
            body = json.loads(request.content)
            self.events.append(
                {**body, 'actor': 'did:plc:nate', 'via': 'test', 'createdAt': 1, 'id': len(self.events) + 1}
            )
            if body['action'] == 'reopened':
                self.waiting[body['subject']] = self.done.pop(body['subject'])
            elif body['action'] in ('acknowledged', 'override_allow', 'override_exclude'):
                self.done[body['subject']] = self.waiting.pop(body['subject'])
            return httpx.Response(200, json={'id': len(self.events)})
        return httpx.Response(404)


@pytest.fixture()
def server():
    fake = FakeApi()
    app = build(Api(base='https://api.test', transport=httpx.MockTransport(fake))).http_app(stateless_http=True)
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
    runner = uvicorn.Server(uvicorn.Config(app, host='127.0.0.1', port=port, log_level='warning'))
    thread = threading.Thread(target=runner.run, daemon=True)
    thread.start()
    while not runner.started:
        time.sleep(0.02)
    yield fake, f'http://127.0.0.1:{port}/mcp'
    runner.should_exit = True
    thread.join()


def client(url: str, key: str = KEY) -> Client:
    return Client(StreamableHttpTransport(url, headers={'authorization': f'Bearer {key}'}))


def test_a_wrong_key_cannot_connect(server):
    _, url = server
    hello = {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}
    headers = {'accept': 'application/json, text/event-stream'}
    for token in ('plyrmod_' + 'cd' * 32, 'not-a-key', None):
        auth = {'authorization': f'Bearer {token}'} if token else {}
        assert httpx.post(url, json=hello, headers=headers | auth).status_code == 401


async def test_brief_splits_what_needs_a_person_from_what_rules_would_do(server):
    _, url = server
    async with client(url) as c:
        brief = (await c.call_tool('brief', {})).structured_content
    assert brief['waiting'] == 2
    assert [i['subject'] for i in brief['needs_you']] == [PART]
    assert brief['needs_you'][0]['why'] == 'reported for someone else\'s music: "kid cudi sample"'
    assert brief['needs_you'][0]['times'] == 2
    assert [i['rule']['rule'] for i in brief['rules_would']] == ['full_copy']
    assert brief['rules_decided'][0]['closed']['by'] == 'rule:own_work'


async def test_decide_and_undo_go_through_the_api_as_the_key_holder(server):
    fake, url = server
    async with client(url) as c:
        await c.call_tool('decide', {'subject': PART, 'decision': 'nothing_wrong'})
        assert fake.events[-1]['action'] == 'acknowledged'
        await c.call_tool('undo', {'subject': OWN, 'note': 'the rule got this one wrong'})
        assert fake.events[-1]['action'] == 'reopened'
        assert OWN in fake.waiting
        with pytest.raises(ToolError, match='nothing to undo'):
            await c.call_tool('undo', {'subject': OWN})
        detail = (await c.call_tool('item', {'subject': TRACK})).structured_content
        assert detail['state'] == 'waiting'
        assert detail['why_in_full'] == 'liana flores - rises the moon (0:00-2:48)'
        rules = (await c.call_tool('rules', {})).structured_content['result']
        assert [r['name'] for r in rules][:2] == ['gone', 'own_work']


async def test_a_key_is_checked_the_first_time_even_right_after_boot(monkeypatch):
    from plyr_moderation import server as module

    monkeypatch.setattr(module.time, 'monotonic', lambda: 5.0)

    class Refuses:
        async def queue(self, *_args, **_kwargs):
            raise module.ApiError(401, 'Unauthorized', 'no')

    verifier = module.AgentKeyVerifier(Refuses())  # type: ignore[arg-type]
    assert await verifier.verify_token('plyrmod_' + 'cd' * 32) is None
